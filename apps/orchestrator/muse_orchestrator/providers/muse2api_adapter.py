from __future__ import annotations

import contextlib

import asyncio
import hashlib
import ipaddress
import json
import os
import re
import socket
import time
import uuid
from typing import Any, Awaitable, Callable
from urllib.parse import quote, urljoin, urlsplit

import httpx
from muse_orchestrator.core.config import SecretRedactor, settings
from muse_orchestrator.providers.base import (
    VideoProvider, ProviderHealth, ModelCapability,
    ImageGenerationRequest, VideoGenerationRequest,
    ProviderTask, ProviderTaskStatus, StoredMedia, ProviderFailure,
    ErrorCategory, classify_http_error, CancelOutcome,
    QUESTION_KINDS, QUESTION_TEXT_MAX_CHARS, QUESTION_OPTIONS_MAX_ITEMS,
    QUESTION_OPTION_MAX_CHARS, ANSWER_TEXT_MAX_CHARS, ANSWER_CHOICE_MAX_CHARS,
)

_DEFAULT_PORTS = {"http": 80, "https": 443}
_REDIRECT_STATUSES = {301, 302, 303, 307, 308}
_MAX_DOWNLOAD_REDIRECTS = 3
_FORBIDDEN_HOSTS = {
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "metadata",
    "metadata.google.internal",
}
_FORBIDDEN_HOST_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home.arpa")

Origin = tuple[str, str, int]


def _origin(url: str) -> Origin | None:
    """Return a canonical (scheme, ASCII host, port) for an HTTP(S) origin."""
    try:
        parts = urlsplit(url)
        scheme = parts.scheme.lower()
        hostname = parts.hostname
        explicit_port = parts.port
        port = explicit_port if explicit_port is not None else _DEFAULT_PORTS.get(scheme)
        # Port zero is reserved and must not alias the scheme's default port.
        # Returning None makes the caller reject it before any network request.
        if port is not None and not 1 <= port <= 65535:
            return None
        if hostname and ":" not in hostname:
            # Normalize IDNs and trailing root dots consistently before comparing
            # provider origins or constructing Host/SNI values.
            hostname = hostname.rstrip(".").encode("idna").decode("ascii").lower()
        elif hostname:
            hostname = hostname.lower()
    except (UnicodeError, ValueError):
        # urlsplit can reject malformed bracketed IPv6 literals and ports.
        return None
    if scheme not in _DEFAULT_PORTS or not hostname or port is None:
        return None
    return scheme, hostname, port


def _is_forbidden_ip(value: str | ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Return True unless an address is globally routable."""
    try:
        if isinstance(value, (ipaddress.IPv4Address, ipaddress.IPv6Address)):
            address = value
        else:
            address = ipaddress.ip_address(value.split("%", 1)[0])
    except ValueError:
        return True
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return (
        not address.is_global
        or address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        or address.is_unspecified
    )


_MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024
_EXT_BY_CONTENT_TYPE = {
    "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "video/mp4": "mp4",
}
_MIME_BY_EXTENSION = {extension: mime for mime, extension in _EXT_BY_CONTENT_TYPE.items()}
_GENERIC_CONTENT_TYPES = {"", "application/octet-stream", "binary/octet-stream"}


def _detect_media_format(content_type: str, header: bytes) -> tuple[str, str]:
    """Infer a supported media format from its signature and reject MIME/body mismatches."""
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        extension = "png"
    elif header.startswith(b"\xff\xd8\xff"):
        extension = "jpg"
    elif header.startswith(b"RIFF") and header[8:12] == b"WEBP":
        extension = "webp"
    elif len(header) >= 12 and header[4:8] == b"ftyp":
        extension = "mp4"
    else:
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST,
            "Provider result does not have a supported image/video signature.",
            retryable=False,
        )

    normalized_type = content_type.split(";", 1)[0].strip().lower()
    declared_extension = _EXT_BY_CONTENT_TYPE.get(normalized_type)
    if normalized_type not in _GENERIC_CONTENT_TYPES and declared_extension is None:
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST, "Provider returned an unsupported media content type.", retryable=False
        )
    if declared_extension is not None and declared_extension != extension:
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST, "Provider media content type does not match its file signature.", retryable=False
        )
    return extension, _MIME_BY_EXTENSION[extension]


async def _read_limited_error_body(resp: httpx.Response, limit: int = 4096) -> str:
    """Read only a small prefix of an upstream error response, then let the stream close.

    Response.aread() buffers the entire body before callers can slice it, so a
    large error page could exhaust memory even though only a short diagnostic is used.
    Chunking and stopping once the byte budget is reached bounds application buffering.
    """
    if limit <= 0:
        return ""
    if getattr(resp, "is_stream_consumed", False):
        return bytes(resp.content[:limit]).decode("utf-8", "replace")
    body = bytearray()
    async for chunk in resp.aiter_bytes(chunk_size=1024):
        remaining = limit - len(body)
        if remaining <= 0:
            break
        body.extend(chunk[:remaining])
        if len(body) >= limit:
            break
    return body.decode("utf-8", "replace")


_MAX_JSON_RESPONSE_BYTES = 2 * 1024 * 1024
# A chat turn on the browser driver may take minutes (the gateway allows 300 s).
CHAT_TIMEOUT_SECONDS = 360.0
CHAT_MAX_RESPONSE_CHARS = 200_000


async def _read_limited_success_body(resp: httpx.Response, limit: int = _MAX_JSON_RESPONSE_BYTES) -> bytes:
    """Read a streamed success body, failing (not truncating) once it exceeds ``limit``."""
    declared = resp.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise ProviderFailure(
            ErrorCategory.UPSTREAM_5XX, "Provider response exceeds the size limit.", resp.status_code, False
        )
    body = bytearray()
    async for chunk in resp.aiter_bytes():
        body.extend(chunk)
        if len(body) > limit:
            raise ProviderFailure(
                ErrorCategory.UPSTREAM_5XX, "Provider response exceeds the size limit.", resp.status_code, False
            )
    return bytes(body)


def _json_bytes_or_fail(body: bytes, status_code: int) -> dict:
    """Parse a provider JSON object from bytes; malformed bodies become ProviderFailure."""
    try:
        data = json.loads(body.decode("utf-8")) if body else None
    except RecursionError as exc:
        # Deeply nested hostile JSON must not crash the worker.
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST, "Provider returned excessively nested JSON.", status_code, False
        ) from exc
    except (ValueError, UnicodeDecodeError) as exc:
        raise ProviderFailure(
            ErrorCategory.UPSTREAM_5XX, "Provider returned a non-JSON response.", status_code, True
        ) from exc
    if not isinstance(data, dict):
        raise ProviderFailure(
            ErrorCategory.UPSTREAM_5XX, "Provider returned an unexpected JSON shape.", status_code, True
        )
    return data


_MAX_TASK_ID_CHARS = 128  # generation_tasks.external_task_id is String(128)
_MAX_STATUS_CHARS = 64
_MAX_URL_CHARS = 4096
_MAX_ACCOUNT_ID_CHARS = 128
_MAX_ERROR_CHARS = 4096


def _bounded_str(value: Any, field: str, limit: int) -> str:
    """Accept only a string (or integer id) within ``limit`` characters."""
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST, f"Provider response field '{field}' has an invalid type.", None, False
        )
    text = str(value).strip()
    if len(text) > limit:
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST, f"Provider response field '{field}' is too long.", None, False
        )
    return text


def _optional_bounded_str(value: Any, field: str, limit: int) -> str | None:
    if value is None or value == "":
        return None
    return _bounded_str(value, field, limit) or None


def _provider_error_message(value: Any) -> str | None:
    """Bounded upstream error text (capped BEFORE the queue redacts it)."""
    if value is None or value == "" or value is False:
        return None
    if isinstance(value, dict) and isinstance(value.get("message"), str):
        value = value["message"]
    if not isinstance(value, str):
        return "Upstream reported an error with a non-text payload."
    return value[:_MAX_ERROR_CHARS]


_MAX_ERROR_CODE_CHARS = 64


def _provider_error_code(value: Any) -> str | None:
    """Machine-readable code of a gateway error object (``{"message", "code"}``)."""
    if not isinstance(value, dict):
        return None
    code = value.get("code")
    if not isinstance(code, str) or not code.strip() or len(code) > _MAX_ERROR_CODE_CHARS:
        return None
    return code.strip()


def _invalid_question(detail: str) -> ProviderFailure:
    return ProviderFailure(
        ErrorCategory.INVALID_REQUEST, f"Provider question is invalid: {detail}.", None, False
    )


def _parse_question(value: Any) -> dict[str, Any] | None:
    """Validate and bound a gateway ``question`` object.

    ``None`` means the gateway sent no question. A present but malformed question is a
    non-retryable INVALID_REQUEST (same policy as other out-of-contract fields).
    """
    if value is None:
        return None
    if not isinstance(value, dict):
        raise _invalid_question("not an object")
    kind = value.get("kind")
    if not isinstance(kind, str) or kind not in QUESTION_KINDS:
        raise _invalid_question("unknown kind")
    text = value.get("text")
    if not isinstance(text, str) or len(text) > QUESTION_TEXT_MAX_CHARS:
        raise _invalid_question("text missing or too long")
    raw_options = value.get("options", [])
    if raw_options is None:
        raw_options = []
    if not isinstance(raw_options, list) or len(raw_options) > QUESTION_OPTIONS_MAX_ITEMS:
        raise _invalid_question("options must be a list of at most 10 items")
    options: list[str] = []
    for option in raw_options:
        if not isinstance(option, str) or len(option) > QUESTION_OPTION_MAX_CHARS:
            raise _invalid_question("option is not a string of at most 200 characters")
        options.append(option)
    asked_at = value.get("asked_at")
    if isinstance(asked_at, bool) or not isinstance(asked_at, (int, float)):
        asked_at = None
    return {
        "kind": kind,
        "text": text,
        "options": options,
        "asked_at": float(asked_at) if asked_at is not None else None,
    }


def _validate_answer(answer: Any) -> dict[str, str]:
    """Exactly one of ``{"text"}`` / ``{"choice"}`` within the gateway's bounds."""
    if not isinstance(answer, dict) or len(answer) != 1:
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST, "Answer must contain exactly one of 'text' or 'choice'.", None, False
        )
    ((key, value),) = answer.items()
    limit = {"text": ANSWER_TEXT_MAX_CHARS, "choice": ANSWER_CHOICE_MAX_CHARS}.get(key)
    if limit is None or not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST,
            "Answer text/choice is empty, too long or of an unknown kind.",
            None,
            False,
        )
    return {key: value}


_STATUS_MAP = {
    "pending": "queued", "queued": "queued",
    "processing": "running", "running": "running",
    # The gateway waits for an operator answer (question/approval/stalled).
    "needs_input": "needs_input",
    "completed": "succeeded", "succeeded": "succeeded", "success": "succeeded",
    "failed": "failed", "error": "failed",
    # Terminal upstream states must not be polled as "running" until max_polls.
    "cancelled": "failed", "canceled": "failed", "expired": "failed",
    "timeout": "failed", "timed_out": "failed", "rejected": "failed",
}


_CANCELLED_STATUSES = frozenset({"cancelled", "canceled"})
# Normalised error code of a task the provider reports as cancelled; the queue maps it to
# the non-retryable ``upstream_cancelled`` category instead of a generation failure.
CANCELLED_ERROR_CODE = "cancelled"
# Cancel is best effort and runs after the local cancel is committed: keep it short.
_CANCEL_TIMEOUT_SECONDS = 10.0


def _cancel_outcome_for_error(status_code: int, body_text: str) -> CancelOutcome | None:
    """Map a cancel-route error response to an outcome, or None for a real failure.

    The gateway answers an unknown task with its error envelope
    (``{"error": {"code": "not_found", ...}}``) and a terminal task with 409. A gateway
    without the cancel route answers FastAPI's default ``404 {"detail": "Not Found"}`` (or
    405), which means cancel is not supported, not that the task is unknown.
    """
    if status_code == 409:
        return CancelOutcome.ALREADY_FINISHED
    if status_code == 405:
        return CancelOutcome.UNSUPPORTED
    if status_code != 404:
        return None
    try:
        data = json.loads(body_text) if body_text else None
    except (ValueError, RecursionError):
        data = None
    if isinstance(data, dict) and isinstance(data.get("error"), dict):
        return CancelOutcome.NOT_FOUND
    return CancelOutcome.UNSUPPORTED


# Image and video tasks are polled on different muse2api routes, but the queue stores
# only an opaque external id; tag image ids so get_task can pick the right route.
_IMAGE_TASK_PREFIX = "image:"


def _result_media_url(data: dict) -> str | None:
    """Media URL from a task view: top-level ``video_url``/``url`` (legacy gateways),
    ``result.url`` (www222fff video tasks) or ``result.data[0].url`` (image tasks)."""
    candidate = data.get("video_url") or data.get("url")
    result = data.get("result")
    if not candidate and isinstance(result, dict):
        candidate = result.get("url")
        items = result.get("data")
        if not candidate and isinstance(items, list) and items and isinstance(items[0], dict):
            candidate = items[0].get("url")
    return _optional_bounded_str(candidate, "url", _MAX_URL_CHARS)


def _whole_seconds(duration_seconds: float) -> int:
    """www222fff accepts an integer duration in [1, 60]; 4.5 would be rejected with 422."""
    return max(1, min(60, round(duration_seconds)))


def _task_from_response(data: dict) -> ProviderTask:
    raw_id = data.get("id") or data.get("task_id")
    task_id = _bounded_str(raw_id, "id", _MAX_TASK_ID_CHARS) if raw_id else ""
    if not task_id:
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST, "Provider response did not include a task id.", None, False
        )
    status = _bounded_str(data.get("status", "queued"), "status", _MAX_STATUS_CHARS)
    return ProviderTask(external_task_id=task_id, status=status, raw_response=data)


# Raised before any request byte left this process: re-sending cannot duplicate work.
_SAFE_BEFORE_SEND_ERRORS = (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)


def _dispatch_outcome_unknown(detail: str) -> ProviderFailure:
    return ProviderFailure(
        ErrorCategory.DISPATCH_OUTCOME_UNKNOWN,
        f"Generate request outcome unknown ({detail}); not retried to avoid a duplicate paid generation.",
        None,
        False,
    )


def muse2api_video_references_supported(gateway_capability: str | None = None) -> bool:
    """Whether video tasks send reference images under the active video payload profile.

    compat and czg86389-hub always send ``reference_images``. www222fff's original schema has
    no such field, so there it depends on the gateway: one that advertises
    ``driver.capabilities.video_references`` in ``/readyz`` (recorded by "Test & probe" as
    ``capabilities_snapshot.video_references == "supported"``) attaches them after the first
    frame (ADR-020 follow-up).
    """
    if settings.video_payload_profile != "www222fff":
        return True
    return gateway_capability == "supported"


# The gateway attaches at most 3 references next to the first frame (4 attachments).
MAX_VIDEO_REFERENCE_IMAGES = 3


# Account quota reads (``account_quotas``): ids the gateway may hand back, how many browser reads
# run at once, and the budget of one read (the studio waits 150 s for the whole answer).
_ACCOUNT_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_QUOTA_PARALLEL = 4
_QUOTA_READ_BUDGET_S = 60.0


class Muse2ApiAdapter(VideoProvider):
    def __init__(
        self,
        base_url: str,
        api_key: str | None = None,
        timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
        proxy: str | None = None,
        dns_resolver: Callable[[str, int], Awaitable[list[tuple[Any, ...]]]] | None = None,
        video_references: str | None = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self._transport = transport
        self.proxy = proxy
        # Injectable for deterministic tests; production uses loop.getaddrinfo so DNS
        # resolution does not block the event loop.
        self._dns_resolver = dns_resolver
        # The connection's probed ``video_references`` capability (see
        # ``muse2api_video_references_supported``).
        self._video_references = video_references

    def _headers(self, idempotency_key: str = "") -> dict[str, str]:
        headers = {"Accept": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        return headers

    def _client(self, timeout: float) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=timeout, proxy=self.proxy, transport=self._transport)

    async def _probe_status(self, client: httpx.AsyncClient, url: str) -> int:
        """Return the status code without buffering the (untrusted) response body."""
        async with client.stream("GET", url) as resp:
            return resp.status_code

    async def _request_json(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str],
        json_body: dict[str, object] | None = None,
        dispatch: bool = False,
        timeout: float | None = None,
    ) -> dict:
        """Send one provider API request with streamed, size-bounded body handling.

        Error bodies are read via ``_read_limited_error_body`` (prefix only) and success
        bodies are capped, so a hostile or broken upstream cannot exhaust memory.

        ``dispatch=True`` (paid generate requests): only failures raised before the request
        was sent (connect/pool errors) stay retryable. A timeout or connection drop after
        sending, a 504 gateway timeout, or an unreadable 2xx body means the provider may have
        accepted the job, so it becomes non-retryable ``dispatch_outcome_unknown``.
        """
        secrets = [self.api_key or ""]
        async with self._client(timeout or self.timeout) as client:
            try:
                async with client.stream(method, url, headers=headers, json=json_body) as resp:
                    status_code = resp.status_code
                    if status_code >= 400:
                        if dispatch and status_code == 504:
                            raise _dispatch_outcome_unknown("HTTP 504 gateway timeout")
                        err_body = await _read_limited_error_body(resp, limit=4096)
                        raise classify_http_error(status_code, SecretRedactor.redact_text(err_body, secrets))
                    body = await _read_limited_success_body(resp)
            except httpx.RequestError as exc:
                if dispatch and not isinstance(exc, _SAFE_BEFORE_SEND_ERRORS):
                    raise _dispatch_outcome_unknown(type(exc).__name__) from exc
                safe_msg = SecretRedactor.redact_text(str(exc), secrets)
                raise ProviderFailure(ErrorCategory.TRANSIENT_NETWORK, safe_msg, retryable=True) from exc
        if dispatch:
            try:
                return _json_bytes_or_fail(body, status_code)
            except ProviderFailure as exc:
                raise _dispatch_outcome_unknown(f"unreadable HTTP {status_code} response") from exc
        return _json_bytes_or_fail(body, status_code)

    async def chat_completion(
        self, messages: list[dict[str, str]], model: str, *, timeout: float = CHAT_TIMEOUT_SECONDS
    ) -> str:
        """One non-streaming ``/v1/chat/completions`` call; returns the assistant text.

        Chat costs no media generation, so transient failures (including the gateway's
        "no account available" while a video holds the account) are retryable.
        """
        data = await self._request_json(
            "POST",
            f"{self.base_url}/v1/chat/completions",
            headers=self._headers(),
            json_body={"model": model, "messages": messages, "stream": False},
            timeout=timeout,
        )
        choices = data.get("choices")
        message = choices[0].get("message") if isinstance(choices, list) and choices and isinstance(choices[0], dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str) or not content.strip():
            raise ProviderFailure(ErrorCategory.INVALID_REQUEST, "Chat response has no message content.", retryable=False)
        return content[:CHAT_MAX_RESPONSE_CHARS]

    async def health(self) -> ProviderHealth:
        start = time.perf_counter()
        async with self._client(10.0) as client:
            try:
                h_status = await self._probe_status(client, f"{self.base_url}/healthz")
                r_status = await self._probe_status(client, f"{self.base_url}/readyz")
                latency = (time.perf_counter() - start) * 1000.0
                healthy = h_status == 200
                ready = r_status == 200
                state = "healthy" if (healthy and ready) else ("degraded" if healthy else "unavailable")
                return ProviderHealth(healthy=healthy, ready=ready, status_state=state, latency_ms=round(latency, 2))
            except httpx.RequestError as exc:
                latency = (time.perf_counter() - start) * 1000.0
                safe_msg = SecretRedactor.redact_text(str(exc), [self.api_key or ""])
                return ProviderHealth(healthy=False, ready=False, status_state="unavailable", latency_ms=round(latency, 2), details={"error": safe_msg})

    async def video_references_capability(self) -> bool | None:
        """Whether the gateway attaches reference images to a video request
        (``/readyz`` ``driver.capabilities.video_references``); None if unknown."""
        try:
            data = await self._request_json("GET", f"{self.base_url}/readyz", headers=self._headers())
        except ProviderFailure:
            return None
        driver = data.get("driver")
        capabilities = driver.get("capabilities") if isinstance(driver, dict) else None
        value = capabilities.get("video_references") if isinstance(capabilities, dict) else None
        return value if isinstance(value, bool) else None

    async def first_frame_capability(self) -> bool | None:
        """Whether the gateway advertises real first-frame (image-to-video) conditioning.

        Read from ``/readyz`` ``driver.capabilities.video_first_frame``. ``None`` means
        unknown: the gateway does not advertise it (e.g. upstream muse2api ``949f326``,
        whose browser driver ignores the frame) or the probe failed.
        """
        try:
            data = await self._request_json("GET", f"{self.base_url}/readyz", headers=self._headers())
        except ProviderFailure:
            return None
        driver = data.get("driver")
        capabilities = driver.get("capabilities") if isinstance(driver, dict) else None
        value = capabilities.get("video_first_frame") if isinstance(capabilities, dict) else None
        return value if isinstance(value, bool) else None

    async def gateway_account_count(self) -> int | None:
        """Accounts the gateway can render with (``/readyz`` ``accounts.total``); None if unknown.

        A connection's ``max_concurrency`` above this only queues work inside the gateway.
        """
        try:
            data = await self._request_json("GET", f"{self.base_url}/readyz", headers=self._headers())
        except ProviderFailure:
            return None
        accounts = data.get("accounts")
        total = accounts.get("total") if isinstance(accounts, dict) else None
        return total if isinstance(total, int) and not isinstance(total, bool) and total >= 0 else None

    async def account_quotas(self, *, refresh: bool = False) -> list[dict[str, Any]]:
        """The muse.ai usage of each gateway account, read-only and spending no generation.

        ``GET /admin/accounts`` lists the accounts (cookie values come back masked and are
        dropped here); ``GET /admin/accounts/{id}/quota`` makes the gateway read the account's
        Usage settings (cached 30 minutes there; ``refresh`` reads them again). Both need the
        gateway's admin key, which falls back to its API key. An account whose live read fails
        (busy tab: 409, driver without quota: 501) keeps the gateway's last snapshot and says why.
        Raises ProviderFailure when the account list itself cannot be read.
        """
        listing = await self._request_json("GET", f"{self.base_url}/admin/accounts", headers=self._headers())
        raw_accounts = listing.get("data")
        accounts = [
            a for a in (raw_accounts if isinstance(raw_accounts, list) else [])
            # The gateway is untrusted input: only a plain id goes into the next URL.
            if isinstance(a, dict) and isinstance(a.get("id"), str) and _ACCOUNT_ID.fullmatch(a["id"])
        ]
        # Each live read drives a browser tab for tens of seconds: read the accounts side by side,
        # each within its own budget, so the whole answer stays under the studio's request timeout.
        gate = asyncio.Semaphore(_QUOTA_PARALLEL)

        async def read(account: dict[str, Any]) -> dict[str, Any]:
            meta = account.get("meta") if isinstance(account.get("meta"), dict) else {}
            snapshot = meta.get("quota") if isinstance(meta.get("quota"), dict) else None
            error: str | None = None
            if account.get("enabled", True):
                url = f"{self.base_url}/admin/accounts/{quote(account['id'], safe='')}/quota"
                async with gate:
                    try:
                        live, error = await asyncio.wait_for(
                            self._read_account_quota(url + ("?refresh=1" if refresh else "")),
                            timeout=_QUOTA_READ_BUDGET_S,
                        )
                    except asyncio.TimeoutError:
                        live, error = None, f"no answer within {int(_QUOTA_READ_BUDGET_S)} s"
                if live is not None:
                    snapshot = live
            return {
                "account_id": account["id"],
                "label": str(account.get("label") or "")[:128],
                "enabled": bool(account.get("enabled", True)),
                "status": str(account.get("status") or "")[:64],
                "quota": snapshot,
                "error": error,
            }

        return list(await asyncio.gather(*(read(account) for account in accounts)))

    async def _read_account_quota(self, url: str) -> tuple[dict[str, Any] | None, str | None]:
        """One account's live quota read: ``(snapshot, None)`` or ``(None, why it failed)``, with
        the gateway's own error message (``{"error": {"message": …}}``, size-bounded, secrets
        redacted) so "cookies are no longer valid" reaches the operator instead of a bare 502."""
        secrets = [self.api_key or ""]
        try:
            async with self._client(_QUOTA_READ_BUDGET_S) as client:
                async with client.stream("GET", url, headers=self._headers()) as resp:
                    if resp.status_code >= 400:
                        raw = await _read_limited_error_body(resp, limit=4096)
                        try:
                            parsed = json.loads(raw)
                        except ValueError:
                            parsed = None
                        err = parsed.get("error") if isinstance(parsed, dict) else None
                        message = err.get("message") if isinstance(err, dict) else None
                        text = message if isinstance(message, str) and message.strip() else raw.strip()
                        reason = SecretRedactor.redact_text(text[:300], secrets) if text else ""
                        return None, f"HTTP {resp.status_code}" + (f": {reason}" if reason else "")
                    body = await _read_limited_success_body(resp)
        except httpx.RequestError as exc:
            return None, SecretRedactor.redact_text(f"{type(exc).__name__}: {exc}", secrets)[:300]
        try:
            data = json.loads(body)
        except ValueError:
            return None, "unreadable quota response"
        quota = data.get("quota") if isinstance(data, dict) else None
        return (quota, None) if isinstance(quota, dict) else (None, "no quota in the response")

    async def list_models(self) -> list[ModelCapability]:
        payload = await self._request_json("GET", f"{self.base_url}/v1/models", headers=self._headers())
        items = payload.get("data", [])
        if not isinstance(items, list):
            items = []
        return [
            ModelCapability(
                model_id=str(item.get("id", "unknown")),
                modality="video" if "video" in str(item.get("id", "")).lower() else ("image" if "image" in str(item.get("id", "")).lower() else "chat"),
                verification_status="unverified",
                raw_metadata=item,
            )
            for item in items
            if isinstance(item, dict)
        ]

    async def generate_image(self, request: ImageGenerationRequest) -> ProviderTask:
        body: dict[str, object] = {
            "model": request.model_id,
            "prompt": request.prompt,
            "async": True,
        }
        profile = settings.video_payload_profile
        if profile in ("www222fff", "compat"):
            # www222fff names the ratio `size`; it ignores `aspect_ratio`, so under "compat" the
            # ratio never reached muse.ai and it picked its own (a 3:2 first frame, 2026-12-05).
            body["size"] = request.aspect_ratio
        if profile != "www222fff":
            body["aspect_ratio"] = request.aspect_ratio
        references = list(request.reference_image_urls or [])
        if references:
            # The muse2api image route reads references only from `image` (the OpenAI images
            # field) and ignores unknown fields: under "compat" they went as `reference_images`
            # and every image was rendered from the text alone (2026-10-30). Only czg86389-hub
            # keeps its own field name.
            body["reference_images" if profile == "czg86389-hub" else "image"] = references
        if request.negative_prompt:
            body["negative_prompt"] = request.negative_prompt
        data = await self._request_json(
            "POST",
            f"{self.base_url}/v1/images/generations",
            headers=self._headers(request.idempotency_key),
            json_body=body,
            dispatch=True,
        )
        try:
            task = _task_from_response(data)
        except ProviderFailure as exc:
            # A 2xx without a usable task id: the job may exist upstream; never re-send.
            raise _dispatch_outcome_unknown("2xx response without a valid task id") from exc
        task.external_task_id = f"{_IMAGE_TASK_PREFIX}{task.external_task_id}"
        if len(task.external_task_id) > _MAX_TASK_ID_CHARS:
            raise _dispatch_outcome_unknown("image task id too long to store")
        received = data.get("references") if isinstance(data, dict) else None
        if isinstance(received, int) and received < len(references):
            # The gateway reports how many references it took: an image rendered without them
            # would ignore the style, the set and the characters, so the task is cancelled.
            with contextlib.suppress(ProviderFailure):
                await self.cancel(task.external_task_id)
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST,
                f"The gateway received {received} of {len(references)} reference images; the task was cancelled.",
                None,
                False,
            )
        return task

    def _build_video_payload(self, request: VideoGenerationRequest) -> dict[str, object]:
        """Build the request body for the selected muse2api schema profile.

        The compat profile preserves the existing aliases for unknown deployments.
        Provider-specific profiles send one frame field only. The www222fff profile
        requires an explicit size value because its accepted format must be confirmed
        against the deployed gateway rather than inferred from the field name.
        """
        profile = settings.video_payload_profile
        body: dict[str, object] = {
            "model": request.model_id,
            "prompt": request.prompt,
            "duration": request.duration_seconds,
        }

        if profile == "www222fff":
            body["duration"] = _whole_seconds(request.duration_seconds)
            size_value = (settings.video_payload_size or "").strip()
            if not size_value:
                raise ValueError(
                    "MUSE2API_VIDEO_SIZE is required for the www222fff video payload profile."
                )
            body["size"] = size_value
        elif profile == "czg86389-hub":
            body["aspect_ratio"] = request.aspect_ratio
        else:  # compat: keep the historical request contract until the deployment is identified.
            body["size"] = request.aspect_ratio
            body["aspect_ratio"] = request.aspect_ratio

        if request.negative_prompt:
            body["negative_prompt"] = request.negative_prompt
        if request.first_frame_url:
            if profile in ("compat", "www222fff"):
                body["image"] = request.first_frame_url
            if profile in ("compat", "czg86389-hub"):
                body["first_frame_image"] = request.first_frame_url
        if request.reference_image_urls and self.supports_video_references:
            body["reference_images"] = request.reference_image_urls
        return body

    @property
    def supports_video_references(self) -> bool:
        """See ``muse2api_video_references_supported`` (gateway capability under www222fff)."""
        return muse2api_video_references_supported(self._video_references)

    async def generate_video(self, request: VideoGenerationRequest) -> ProviderTask:
        body = self._build_video_payload(request)
        data = await self._request_json(
            "POST",
            f"{self.base_url}/v1/videos",
            headers=self._headers(request.idempotency_key),
            json_body=body,
            dispatch=True,
        )
        try:
            return _task_from_response(data)
        except ProviderFailure as exc:
            # A 2xx without a usable task id: the job may exist upstream; never re-send.
            raise _dispatch_outcome_unknown("2xx response without a valid task id") from exc

    def _task_route(self, task_id: str) -> str:
        if task_id.startswith(_IMAGE_TASK_PREFIX):
            upstream_id = task_id[len(_IMAGE_TASK_PREFIX):]
            return f"{self.base_url}/v1/images/generations/{quote(upstream_id, safe='')}"
        return f"{self.base_url}/v1/videos/{quote(task_id, safe='')}"

    @staticmethod
    def _status_from_view(task_id: str, data: dict) -> ProviderTaskStatus:
        raw_status = _bounded_str(data.get("status", "running"), "status", _MAX_STATUS_CHARS).lower()
        status = _STATUS_MAP.get(raw_status, "running")
        error = data.get("error")
        error_code = _provider_error_code(error)
        if raw_status in _CANCELLED_STATUSES and error_code is None:
            error_code = CANCELLED_ERROR_CODE
        return ProviderTaskStatus(
            external_task_id=task_id,
            status=status,
            result_media_url=_result_media_url(data),
            error_message=_provider_error_message(error),
            account_used=_optional_bounded_str(data.get("account_id"), "account_id", _MAX_ACCOUNT_ID_CHARS),
            error_code=error_code,
            question=_parse_question(data.get("question")) if status == "needs_input" else None,
        )

    async def get_task(self, task_id: str) -> ProviderTaskStatus:
        data = await self._request_json("GET", self._task_route(task_id), headers=self._headers())
        return self._status_from_view(task_id, data)

    async def reply(self, task_id: str, answer: dict[str, str]) -> ProviderTaskStatus:
        """Answer the question a task is waiting on (``POST .../{id}/reply``).

        HTTP 409 (task not waiting for input) becomes non-retryable INPUT_NOT_PENDING;
        400/404/422 stay INVALID_REQUEST via ``classify_http_error``. Image tasks
        (``image:`` external ids) use the image reply route.
        """
        body = _validate_answer(answer)
        try:
            data = await self._request_json(
                "POST", f"{self._task_route(task_id)}/reply", headers=self._headers(), json_body=body
            )
        except ProviderFailure as exc:
            if exc.http_status == 409:
                raise ProviderFailure(
                    ErrorCategory.INPUT_NOT_PENDING,
                    "Provider task is not waiting for input (already answered, timed out or finished).",
                    409,
                    False,
                ) from exc
            raise
        return self._status_from_view(task_id, data)

    async def cancel(self, task_id: str) -> CancelOutcome:
        """Ask the gateway to cancel a task (``POST .../{id}/cancel``, no body).

        200 with ``status: cancelled`` -> CANCELLED; 409 or an already terminal view ->
        ALREADY_FINISHED; 404 with the gateway error envelope -> NOT_FOUND; a 404 without
        the envelope or 405 (gateway without the route) -> UNSUPPORTED. Other HTTP errors,
        network errors and malformed bodies raise ProviderFailure. Image tasks
        (``image:`` external ids) use the image route. Uses a short timeout because the
        caller treats cancel as best effort.
        """
        url = f"{self._task_route(task_id)}/cancel"
        secrets = [self.api_key or ""]
        async with self._client(min(self.timeout, _CANCEL_TIMEOUT_SECONDS)) as client:
            try:
                async with client.stream("POST", url, headers=self._headers()) as resp:
                    status_code = resp.status_code
                    if status_code >= 400:
                        err_body = await _read_limited_error_body(resp, limit=4096)
                        outcome = _cancel_outcome_for_error(status_code, err_body)
                        if outcome is not None:
                            return outcome
                        raise classify_http_error(status_code, SecretRedactor.redact_text(err_body, secrets))
                    body = await _read_limited_success_body(resp)
            except httpx.RequestError as exc:
                safe_msg = SecretRedactor.redact_text(str(exc), secrets)
                raise ProviderFailure(ErrorCategory.TRANSIENT_NETWORK, safe_msg, retryable=True) from exc
        data = _json_bytes_or_fail(body, status_code)
        raw_status = _bounded_str(data.get("status", ""), "status", _MAX_STATUS_CHARS).lower()
        if raw_status in _CANCELLED_STATUSES:
            return CancelOutcome.CANCELLED
        if _STATUS_MAP.get(raw_status) in ("succeeded", "failed"):
            return CancelOutcome.ALREADY_FINISHED
        raise ProviderFailure(
            ErrorCategory.INVALID_REQUEST,
            "Provider did not confirm the cancellation.",
            status_code,
            False,
        )

    def _is_provider_origin(self, url: str) -> bool:
        origin = _origin(url)
        return origin is not None and origin == _origin(self.base_url)

    def _validate_download_url(self, url: str) -> str:
        """Validate URL syntax and transport policy before DNS resolution."""
        origin = _origin(url)
        if origin is None:
            raise ProviderFailure(ErrorCategory.INVALID_REQUEST, "Result URL must be an absolute http(s) URL.")
        parts = urlsplit(url)
        if parts.username is not None or parts.password is not None:
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST,
                "Result URLs containing embedded credentials are not allowed.",
                retryable=False,
            )
        if origin != _origin(self.base_url) and origin[0] != "https":
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST, "Result URLs on another host must use https."
            )
        return url

    def _resolve_download_url(self, result_ref: str) -> str:
        ref = result_ref.strip()
        if "://" in ref or ref.startswith("//"):
            if ref.startswith("//"):
                raise ProviderFailure(ErrorCategory.INVALID_REQUEST, "Result URL must be an absolute http(s) URL.")
            return self._validate_download_url(ref)
        segments = [segment for segment in ref.split("/") if segment]
        if not segments or "\\" in ref or any(segment in {".", ".."} for segment in segments):
            raise ProviderFailure(ErrorCategory.INVALID_REQUEST, "Result reference is not a valid media id.")
        return f"{self.base_url}/v1/media/{quote('/'.join(segments), safe='/')}"

    async def _pin_download_url(self, url: str) -> tuple[str, dict[str, str], dict[str, Any]]:
        """Resolve and pin an untrusted download host before connecting.

        The configured provider origin is trusted configuration (including private
        self-hosted providers). Every other DNS host is resolved asynchronously,
        all answers are checked, and the request URL is rewritten to one validated IP.
        Host and TLS SNI/certificate verification continue to use the original name.
        """
        self._validate_download_url(url)
        if self._is_provider_origin(url):
            return url, {}, {}

        parts = urlsplit(url)
        hostname = parts.hostname
        if not hostname:
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST, "SSRF blocked: missing destination hostname.", retryable=False
            )

        # Scoped IPv6 literals are interface-dependent and should never be accepted
        # for untrusted URLs, even if the underlying address itself is globally routable.
        if ":" in hostname and "%" in hostname:
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST,
                "SSRF blocked: scoped IPv6 addresses are not allowed.",
                retryable=False,
            )

        try:
            literal_ip = ipaddress.ip_address(hostname)
        except ValueError:
            literal_ip = None

        if literal_ip is not None:
            if _is_forbidden_ip(literal_ip):
                raise ProviderFailure(
                    ErrorCategory.INVALID_REQUEST,
                    f"SSRF blocked: non-public IP literal '{hostname}'.",
                    retryable=False,
                )
            # A public IP literal is already pinned and requires no DNS lookup.
            return url, {}, {}

        try:
            ascii_hostname = hostname.rstrip(".").encode("idna").decode("ascii").lower()
        except UnicodeError as exc:
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST,
                "SSRF blocked: destination hostname is invalid.",
                retryable=False,
            ) from exc

        # Block local/single-label names independently of DNS answers; resolvers may
        # apply search domains or multicast DNS and map them to internal services.
        if (
            not ascii_hostname
            or "." not in ascii_hostname
            or ascii_hostname in _FORBIDDEN_HOSTS
            or ascii_hostname.endswith(_FORBIDDEN_HOST_SUFFIXES)
        ):
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST,
                "SSRF blocked: destination uses a local or non-public hostname.",
                retryable=False,
            )

        port = parts.port or _DEFAULT_PORTS[parts.scheme.lower()]
        try:
            if self._dns_resolver is not None:
                records = await asyncio.wait_for(self._dns_resolver(ascii_hostname, port), timeout=5.0)
            else:
                records = await asyncio.wait_for(
                    asyncio.get_running_loop().getaddrinfo(ascii_hostname, port, type=socket.SOCK_STREAM),
                    timeout=5.0,
                )
        except (OSError, asyncio.TimeoutError) as exc:
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST,
                "SSRF blocked: destination hostname could not be resolved safely.",
                retryable=False,
            ) from exc

        if not records:
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST,
                "SSRF blocked: destination hostname returned no addresses.",
                retryable=False,
            )

        resolved: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
        for record in records:
            try:
                if not isinstance(record, (tuple, list)) or len(record) != 5:
                    raise ValueError("malformed getaddrinfo record")
                family, _socktype, _protocol, _canonical_name, sockaddr = record
                if family not in (socket.AF_INET, socket.AF_INET6):
                    raise ValueError("unsupported DNS address family")
                if not isinstance(sockaddr, (tuple, list)) or len(sockaddr) < 2:
                    raise ValueError("malformed socket address")
                raw_address = sockaddr[0]
                # Scope IDs are not valid DNS answers for this public-host pinning path.
                if "%" in str(raw_address):
                    raise ValueError("scoped DNS address")
                address = ipaddress.ip_address(str(raw_address))
                if (family == socket.AF_INET and address.version != 4) or (
                    family == socket.AF_INET6 and address.version != 6
                ):
                    raise ValueError("address does not match DNS family")
            except (IndexError, TypeError, ValueError) as exc:
                # Any malformed answer invalidates the whole DNS result; do not
                # silently discard it and select a different, possibly attacker-chosen IP.
                raise ProviderFailure(
                    ErrorCategory.INVALID_REQUEST,
                    "SSRF blocked: DNS returned an invalid address record.",
                    retryable=False,
                ) from exc

            # Reject the whole host if any answer is private/reserved, rather than
            # selecting a public answer while another answer points into a private net.
            if _is_forbidden_ip(address):
                raise ProviderFailure(
                    ErrorCategory.INVALID_REQUEST,
                    f"SSRF blocked: destination hostname '{ascii_hostname}' resolved to a non-public IP.",
                    retryable=False,
                )
            resolved.append(address)

        if not resolved:
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST,
                "SSRF blocked: DNS returned no usable addresses.",
                retryable=False,
            )

        # Pin the TCP destination so the HTTP client cannot do a second DNS lookup
        # after validation. For HTTPS, keep Host, SNI and certificate checks on the
        # canonical original DNS name; URL rewriting alone would validate against the IP.
        pinned_ip = resolved[0]
        pinned_host = f"[{pinned_ip.compressed}]" if pinned_ip.version == 6 else pinned_ip.compressed
        port_suffix = f":{parts.port}" if parts.port is not None else ""
        pinned_netloc = f"{pinned_host}{port_suffix}"
        pinned_url = parts._replace(netloc=pinned_netloc).geturl()

        host_header = ascii_hostname
        if parts.port is not None:
            host_header = f"{host_header}:{parts.port}"
        request_headers = {"Host": host_header}
        request_extensions: dict[str, Any] = {}
        if parts.scheme.lower() == "https":
            request_extensions["sni_hostname"] = ascii_hostname
        return pinned_url, request_headers, request_extensions

    async def download_result(self, result_ref: str, dest_dir: str) -> StoredMedia:
        # P1a: network and filesystem errors become ProviderFailure so the queue can
        # retry or fail the task instead of leaving it stuck in RUNNING.
        # P2b: stream straight to a temp file (hashed incrementally) instead of
        # buffering the whole file in RAM.
        try:
            os.makedirs(dest_dir, exist_ok=True)
        except OSError as exc:
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST, f"Cannot create download directory: {exc}", None, False
            ) from exc
        url = self._resolve_download_url(result_ref)
        tmp_path = os.path.join(dest_dir, f".download_{os.urandom(8).hex()}.tmp")
        hasher = hashlib.sha256()
        total = 0
        prefix = bytearray()
        content_type = ""
        ext = ""
        mime = ""
        try:
            async with httpx.AsyncClient(
                timeout=60.0, follow_redirects=False, transport=self._transport, proxy=self.proxy
            ) as client:
                # Once the redirect chain leaves the provider origin it is untrusted for the
                # rest of the download: a foreign host could bounce back to the provider to
                # make us replay the key against an attacker-chosen path.
                left_provider_origin = False
                for _hop in range(_MAX_DOWNLOAD_REDIRECTS + 1):
                    # The API key is only ever sent to the provider's own origin, never to a
                    # host named in an upstream response or in a redirect.
                    request_url, pinned_headers, request_extensions = await self._pin_download_url(url)
                    headers = {"Accept": "*/*", **pinned_headers}
                    if not self._is_provider_origin(url):
                        left_provider_origin = True
                    if not left_provider_origin and self.api_key:
                        headers["Authorization"] = f"Bearer {self.api_key}"
                    try:
                        async with client.stream(
                            "GET", request_url, headers=headers, extensions=request_extensions
                        ) as resp:
                            if resp.status_code in _REDIRECT_STATUSES:
                                location = resp.headers.get("location")
                                if not location:
                                    raise ProviderFailure(
                                        ErrorCategory.INVALID_REQUEST, "Result download redirected without a location."
                                    )
                                url = self._validate_download_url(urljoin(url, location))
                                continue
                            if resp.status_code >= 400:
                                body = await _read_limited_error_body(resp, limit=4096)
                                raise classify_http_error(
                                    resp.status_code,
                                    SecretRedactor.redact_text(body, [self.api_key or ""]),
                                )
                            if resp.status_code != 200:
                                raise ProviderFailure(
                                    ErrorCategory.INVALID_REQUEST, f"Unexpected status {resp.status_code} while downloading result."
                                )
                            declared = resp.headers.get("content-length")
                            if declared and declared.isdigit() and int(declared) > _MAX_DOWNLOAD_BYTES:
                                raise ProviderFailure(ErrorCategory.INVALID_REQUEST, "Result file exceeds the size limit.")
                            try:
                                f = open(tmp_path, "wb")
                            except OSError as exc:
                                raise ProviderFailure(
                                    ErrorCategory.INVALID_REQUEST, f"Cannot write download file: {exc}", None, False
                                ) from exc
                            try:
                                async for chunk in resp.aiter_bytes():
                                    total += len(chunk)
                                    if total > _MAX_DOWNLOAD_BYTES:
                                        raise ProviderFailure(ErrorCategory.INVALID_REQUEST, "Result file exceeds the size limit.")
                                    hasher.update(chunk)
                                    if len(prefix) < 32:
                                        prefix.extend(chunk[: 32 - len(prefix)])
                                    try:
                                        f.write(chunk)
                                    except OSError as exc:
                                        raise ProviderFailure(
                                            ErrorCategory.INVALID_REQUEST, f"Failed writing download file: {exc}", None, False
                                        ) from exc
                            finally:
                                f.close()
                            if total == 0:
                                raise ProviderFailure(
                                    ErrorCategory.INVALID_REQUEST, "Provider returned an empty media file.", retryable=False
                                )
                            content_type = resp.headers.get("content-type", "").split(";")[0].strip().lower()
                            ext, mime = _detect_media_format(content_type, bytes(prefix))
                            break
                    except httpx.RequestError as exc:
                        # Timeouts, connection resets, DNS failures: transient, safe to retry.
                        safe_msg = SecretRedactor.redact_text(str(exc), [self.api_key or ""])
                        raise ProviderFailure(ErrorCategory.TRANSIENT_NETWORK, safe_msg, retryable=True) from exc
                else:
                    raise ProviderFailure(ErrorCategory.INVALID_REQUEST, "Result download redirected too many times.")
        except BaseException:
            # Remove the partial temp file on every failure (including cancellation and
            # unexpected errors); the queue decides retry vs terminal.
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
            raise
        digest = hasher.hexdigest()
        file_path = os.path.join(dest_dir, f"{digest[:16]}_{uuid.uuid4().hex[:8]}.{ext}")
        try:
            os.replace(tmp_path, file_path)
        except OSError as exc:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
            raise ProviderFailure(
                ErrorCategory.INVALID_REQUEST, f"Cannot finalize download file: {exc}", None, False
            ) from exc
        return StoredMedia(local_path=file_path, mime_type=mime, size_bytes=total, sha256=digest)
