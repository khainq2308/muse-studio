"""Chat-model review of a whole script's story logic before generation (``services/script_logic.py``).

``stage`` queues a review on the project (``projects.logic_review``, migration 0022); the worker runs
``run_staged``: the script goes to the chat model in chunks of shots with the definitions and the shot
before each chunk, and the issues it reports are stored with the hash of the script it read. ``get``
says whether that review is still current. Chat turns only; nothing is generated, nothing is blocked.
"""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from muse_orchestrator.application.frame_qc_service import BUSY_RETRY_DELAYS_SECONDS, DEFAULT_QC_MODEL
from muse_orchestrator.application.script_normalization_service import _chat_provider
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import SecretRedactor
from muse_orchestrator.core.security import vault
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.providers.base import ProviderFailure
from muse_orchestrator.services import script_logic

logger = logging.getLogger(__name__)

STALE_AFTER = timedelta(minutes=30)
CHAT_TIMEOUT_SECONDS = 300.0
JSON_ONLY_RETRY = "Your answer had no JSON object. Reply again with ONLY the JSON object described above."
_LANGUAGES = {"vi": "Vietnamese", "en": "English", "ja": "Japanese", "zh": "Chinese", "ko": "Korean"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _in_progress(review: dict[str, Any] | None) -> bool:
    if not review or review.get("state") not in ("queued", "running"):
        return False
    try:
        since = datetime.fromisoformat(str(review.get("started_at") or review.get("queued_at")))
    except ValueError:
        return False
    return datetime.now(timezone.utc) - since < STALE_AFTER


class ScriptLogicService:
    def __init__(
        self,
        repository: StudioRepository,
        *,
        provider_factory: Callable[[Any], Any] = _chat_provider,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.repository = repository
        self.provider_factory = provider_factory
        self.sleep = sleep

    async def _digest(self, project_id: str) -> tuple[list[str], list[str], dict[int, str]]:
        scenes = await self.repository.list_project_scenes(project_id)
        shots = await self.repository.list_project_shots(project_id) or []
        entries = await self.repository.list_story_bible_entries(project_id)
        definitions, blocks = script_logic.script_digest(scenes, shots, entries)
        numbers = {n: shot.id for n, _scene, shot in script_logic.numbered_shots(scenes, shots)}
        return definitions, blocks, numbers

    async def get(self, project_id: str) -> dict[str, Any] | None:
        """The stored review with ``current``: whether the script is still the one it read."""
        project = await self.repository.get_project(project_id)
        if project is None:
            raise ApplicationError(404, "Project không tồn tại.")
        review = dict(project.logic_review or {})
        if not review:
            return None
        definitions, blocks, _numbers = await self._digest(project_id)
        review["current"] = review.get("script_hash") == script_logic.script_hash(definitions, blocks)
        return review

    async def gate(self, project_id: str) -> tuple[str, str] | None:
        """Why first frames should not be drawn yet: ``(category, message)``, or None when the script was
        reviewed as it stands and no blocker is left (production gate, 2026-12-18). On "Tiệm sách cũ"
        frames were drawn from an unreviewed script and the film lost a character between shots."""
        review = await self.get(project_id)
        if review is None or review.get("state") != "done":
            return ("logic_review_missing",
                    "Kịch bản chưa được rà logic. Chạy 'Rà logic kịch bản' trước khi tạo khung đầu.")
        if not review.get("current"):
            return ("logic_review_stale",
                    "Kịch bản đã đổi sau lần rà logic gần nhất. Rà lại trước khi tạo khung đầu.")
        blockers = [i for i in review.get("issues") or [] if i.get("severity") == "blocker"]
        if blockers:
            shots = ", ".join(sorted({f"shot {i.get('shot_number')}" for i in blockers}))
            return ("logic_review_blockers",
                    f"Rà logic còn {len(blockers)} lỗi chặn ({shots}). Sửa kịch bản rồi rà lại.")
        return None

    async def stage(self, project_id: str, *, connection_id: str, model_id: str | None = None) -> dict[str, Any]:
        project = await self.repository.get_project(project_id)
        if project is None:
            raise ApplicationError(404, "Project không tồn tại.")
        connection = await self.repository.get_connection(connection_id)
        if connection is None or not connection.enabled or connection.provider_type != "muse2api":
            raise ApplicationError(422, "Rà logic cần connection muse2api đang bật.",
                                   category="qc_connection_unsupported", retryable=False)
        if not (await self.repository.list_project_shots(project_id) or []):
            raise ApplicationError(422, "Project chưa có shot nào để rà.", category="no_shots", retryable=False)
        if _in_progress(project.logic_review):
            raise ApplicationError(409, "Kịch bản đang được rà.", category="check_in_progress", retryable=True)
        project.logic_review = {"state": "queued", "connection_id": connection.id,
                                "model_id": model_id or DEFAULT_QC_MODEL, "queued_at": _now()}
        await self.repository.session.commit()
        return await self.get(project_id) or {}

    async def release_unscheduled(self, project_id: str) -> dict[str, Any]:
        """A review staged but never scheduled (queue unreachable) fails now instead of blocking."""
        await self._store(project_id, {"state": "failed", "checked_at": _now(),
                                       "error": "The review could not be scheduled; start it again."})
        return await self.get(project_id) or {}

    async def run_staged(self, project_id: str) -> str:
        """Worker entry point: review the script and store the issues; return the final state."""
        project = await self.repository.get_project(project_id)
        review = dict((project.logic_review if project is not None else None) or {})
        if project is None or review.get("state") != "queued":
            return str(review.get("state") or "missing")
        project.logic_review = {**review, "state": "running", "started_at": _now()}
        await self.repository.session.commit()
        connection = await self.repository.get_connection(str(review.get("connection_id")))
        secrets = [vault.decrypt(connection.encrypted_api_key) or ""] if connection is not None else []
        try:
            if connection is None or not connection.enabled:
                raise ApplicationError(422, "Connection không còn dùng được.")
            definitions, blocks, numbers = await self._digest(project_id)
            language = _LANGUAGES.get(project.language, project.language or "English")
            provider = self.provider_factory(connection)
            model = str(review.get("model_id") or DEFAULT_QC_MODEL)
            issues: list[dict[str, Any]] = []
            parts = script_logic.chunks(blocks)
            for index, (chunk, context) in enumerate(parts):
                first = (index * script_logic.MAX_SHOTS_PER_CHUNK) + 1
                chunk_numbers = {n: numbers[n] for n in range(first, first + len(chunk)) if n in numbers}
                prompt = script_logic.review_prompt(definitions, chunk, context, language)
                issues += await self._review_chunk(provider, model, prompt, chunk_numbers)
        except (ApplicationError, ProviderFailure, ValueError) as exc:
            message = exc.message if isinstance(exc, ProviderFailure) else str(exc)
            await self._store(project_id, {**review, "state": "failed", "checked_at": _now(),
                                           "error": SecretRedactor.redact_text(message, secrets)[:500]})
            return "failed"
        except Exception:  # noqa: BLE001 - never leave the review "running"
            logger.exception("Logic review of project %s failed", project_id)
            await self._store(project_id, {**review, "state": "failed", "checked_at": _now(),
                                           "error": "Unexpected logic review error."})
            return "failed"
        order = {s: i for i, s in enumerate(script_logic.SEVERITIES)}
        issues.sort(key=lambda i: (i["shot_number"], order[i["severity"]]))
        await self._store(project_id, {
            **review, "state": "done", "checked_at": _now(), "issues": issues,
            "script_hash": script_logic.script_hash(definitions, blocks), "shots": len(blocks), "chunks": len(parts),
        })
        return "done"

    async def _review_chunk(self, provider: Any, model: str, prompt: str, numbers: dict[int, str]) -> list[dict[str, Any]]:
        messages: list[dict[str, Any]] = [{"role": "user", "content": prompt}]
        reply = await self._chat(provider, messages, model)
        try:
            return script_logic.parse_review(reply, numbers)
        except ValueError:
            messages += [{"role": "assistant", "content": reply}, {"role": "user", "content": JSON_ONLY_RETRY}]
            return script_logic.parse_review(await self._chat(provider, messages, model), numbers)

    async def _chat(self, provider: Any, messages: list[dict[str, Any]], model: str) -> str:
        for delay in (*BUSY_RETRY_DELAYS_SECONDS, None):
            try:
                return await provider.chat_completion(messages, model, timeout=CHAT_TIMEOUT_SECONDS)
            except ProviderFailure as exc:
                if not exc.retryable or delay is None:
                    raise
                await self.sleep(delay)
        raise AssertionError("unreachable")  # pragma: no cover

    async def _store(self, project_id: str, review: dict[str, Any]) -> None:
        session = self.repository.session
        await session.rollback()
        project = await self.repository.get_project(project_id)
        if project is not None:
            project.logic_review = review
            await session.commit()
