"""Helpers for the full-pipeline end-to-end test (plain module, no tests).

* ``resolve_config`` turns the environment into a ``PipelineConfig`` and REFUSES (``ConfigError``)
  every unsafe live configuration: a live run needs the gateway URL, the key and an explicit
  spend confirmation, and it is never silently downgraded to offline or skipped.
* ``Secret`` / ``redact`` keep the gateway key out of reprs, exceptions, logs and reports.
* ``FakeVideoGateway`` speaks the muse2api VIDEO contract (www222fff payload profile) over
  real HTTP and serves real media produced by ffmpeg, so the real ``Muse2ApiAdapter`` and the
  real worker run unmodified in offline mode.
* ``RunReport`` records the evidence of one run as ``report.md`` + ``report.json``.

No ``muse_orchestrator`` import: the pytest process must not bind application settings.
"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import struct
import subprocess
import threading
import time
import uuid
import zlib
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from fractions import Fraction
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

ORCHESTRATOR_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = ORCHESTRATOR_DIR.parents[1]

MODE_OFFLINE = "offline"
MODE_LIVE = "live"
DEFAULT_VIDEO_MODEL = "muse-video"
DEFAULT_LIVE_TIMEOUT_SECONDS = 1500.0
MAX_LIVE_TIMEOUT_SECONDS = 7200.0
REQUESTED_DURATION_SECONDS = 4

# What the muse2api mock driver returns: an `ftyp` header with nothing decodable behind it.
PLACEHOLDER_MP4 = b"\x00\x00\x00\x18ftypmp42mock"

_MODEL_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")


class ConfigError(ValueError):
    """The requested run configuration is unsafe or incomplete; nothing was started."""


# ----------------------------------------------------------------------------- secrets


class Secret:
    """Holds a credential; ``repr``/``str`` never reveal it (pytest dumps locals on failure)."""

    __slots__ = ("_value",)

    def __init__(self, value: str) -> None:
        self._value = value

    def reveal(self) -> str:
        return self._value

    def __repr__(self) -> str:
        return "<Secret redacted>"

    __str__ = __repr__

    def __bool__(self) -> bool:
        return bool(self._value)


_BEARER = re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+")
_SK_TOKEN = re.compile(r"\bsk-[A-Za-z0-9_-]{8,}")


def redact(text: str, *secrets: Secret | str | None) -> str:
    """Replace every known secret and any bearer/sk- token with ``***``."""
    out = text
    for secret in secrets:
        value = secret.reveal() if isinstance(secret, Secret) else secret
        if value and len(value) >= 4:
            out = out.replace(value, "***")
    out = _BEARER.sub("Bearer ***", out)
    return _SK_TOKEN.sub("sk-***", out)


# ----------------------------------------------------------------------------- config


@dataclass(frozen=True)
class PipelineConfig:
    mode: str
    video_model: str
    timeout_seconds: float
    live_url: str | None = None
    live_key: Secret | None = None

    @property
    def is_live(self) -> bool:
        return self.mode == MODE_LIVE

    @property
    def gateway_host(self) -> str | None:
        return urlsplit(self.live_url).hostname if self.live_url else None


def _validate_live_url(raw: str) -> str:
    parts = urlsplit(raw)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ConfigError("MUSE2API_LIVE_URL must be an absolute http(s) URL such as http://127.0.0.1:18610.")
    if parts.username is not None or parts.password is not None or parts.query or parts.fragment:
        raise ConfigError("MUSE2API_LIVE_URL must not contain credentials, a query string or a fragment.")
    try:
        parts.port  # noqa: B018 - raises ValueError for an invalid port
    except ValueError as exc:
        raise ConfigError("MUSE2API_LIVE_URL has an invalid port.") from exc
    return raw.rstrip("/")


def resolve_config(env: Mapping[str, str]) -> PipelineConfig:
    """Build the run configuration from ``env`` or raise ``ConfigError`` (never spends)."""
    mode = (env.get("PIPELINE_E2E_MODE") or MODE_OFFLINE).strip().lower()
    if mode not in (MODE_OFFLINE, MODE_LIVE):
        raise ConfigError(f"PIPELINE_E2E_MODE must be 'offline' or 'live', got {mode!r}.")
    if mode == MODE_OFFLINE:
        return PipelineConfig(mode=MODE_OFFLINE, video_model=DEFAULT_VIDEO_MODEL, timeout_seconds=180.0)

    url = (env.get("MUSE2API_LIVE_URL") or "").strip()
    key = (env.get("MUSE2API_LIVE_KEY") or "").strip()
    missing = [name for name, value in (("MUSE2API_LIVE_URL", url), ("MUSE2API_LIVE_KEY", key)) if not value]
    if missing:
        raise ConfigError(
            "PIPELINE_E2E_MODE=live requires " + " and ".join(missing) + " in the environment; "
            "refusing to run (nothing was started, nothing was spent)."
        )
    if (env.get("MUSE2API_LIVE_CONFIRM_SPEND") or "").strip() != "1":
        raise ConfigError(
            "PIPELINE_E2E_MODE=live creates one PAID ~4 s video (about 4-10+ minutes on one real "
            "muse.ai account). Set MUSE2API_LIVE_CONFIRM_SPEND=1 to confirm; refusing to spend."
        )
    url = _validate_live_url(url)

    model = (env.get("MUSE2API_LIVE_VIDEO_MODEL") or DEFAULT_VIDEO_MODEL).strip()
    if not _MODEL_PATTERN.match(model):
        raise ConfigError("MUSE2API_LIVE_VIDEO_MODEL contains characters that are not allowed in a model id.")
    raw_timeout = (env.get("MUSE2API_LIVE_TIMEOUT") or "").strip()
    try:
        timeout = float(raw_timeout) if raw_timeout else DEFAULT_LIVE_TIMEOUT_SECONDS
    except ValueError as exc:
        raise ConfigError("MUSE2API_LIVE_TIMEOUT must be a number of seconds.") from exc
    if not 60.0 <= timeout <= MAX_LIVE_TIMEOUT_SECONDS:
        raise ConfigError(f"MUSE2API_LIVE_TIMEOUT must be between 60 and {MAX_LIVE_TIMEOUT_SECONDS:g} seconds.")
    return PipelineConfig(
        mode=MODE_LIVE,
        video_model=model,
        timeout_seconds=timeout,
        live_url=url,
        live_key=Secret(key),
    )


# ----------------------------------------------------------------------------- media


def tool_available() -> bool:
    return bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


def ffmpeg_version_line() -> str:
    try:
        out = subprocess.run(["ffmpeg", "-version"], capture_output=True, timeout=15, check=True)
        return out.stdout.decode(errors="replace").splitlines()[0][:120]
    except (OSError, subprocess.SubprocessError, IndexError):
        return "unknown"


def build_test_video(dest: Path, *, seconds: int = 4, fps: int = 30, size: str = "640x360") -> bytes:
    """A small REAL MP4 (h264, yuv420p, constant frame rate) made by ffmpeg's lavfi source."""
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", f"testsrc2=duration={seconds}:size={size}:rate={fps}",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", str(fps), "-movflags", "+faststart",
        str(dest),
    ]
    proc = subprocess.run(cmd, capture_output=True, timeout=120)
    if proc.returncode != 0:
        raise AssertionError("ffmpeg could not build the offline test video: " + proc.stderr.decode(errors="replace")[-500:])
    return dest.read_bytes()


class ProbeError(AssertionError):
    """ffprobe could not decode the file."""


def _fps(value: str | None) -> float | None:
    try:
        return float(Fraction(value)) if value and value != "0/0" else None
    except (ValueError, ZeroDivisionError):
        return None


def ffprobe_summary(path: Path) -> dict[str, Any]:
    """Container + first video stream facts; raises ``ProbeError`` when the file is undecodable."""
    cmd = [
        "ffprobe", "-v", "error", "-of", "json",
        "-show_entries",
        "format=format_name,duration,size:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,duration",
        str(path),
    ]
    proc = subprocess.run(cmd, capture_output=True, timeout=60)
    if proc.returncode != 0:
        raise ProbeError("ffprobe failed: " + proc.stderr.decode(errors="replace")[-300:])
    data = json.loads(proc.stdout.decode(errors="replace") or "{}")
    streams = [s for s in data.get("streams", []) if isinstance(s, dict)]
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    fmt = data.get("format", {}) if isinstance(data.get("format"), dict) else {}
    duration = fmt.get("duration")
    return {
        "format_name": fmt.get("format_name"),
        "duration_seconds": float(duration) if duration not in (None, "N/A") else None,
        "size_bytes": int(fmt["size"]) if str(fmt.get("size", "")).isdigit() else None,
        "has_video": video is not None,
        "video": None
        if video is None
        else {
            "codec": video.get("codec_name"),
            "width": video.get("width"),
            "height": video.get("height"),
            "pix_fmt": video.get("pix_fmt"),
            "fps": _fps(video.get("r_frame_rate")),
        },
        "audio_streams": sum(1 for s in streams if s.get("codec_type") == "audio"),
    }


def validate_png(data: bytes) -> tuple[int, int]:
    """Check signature, chunk CRCs, IHDR first, IDAT present, IEND last. Returns (width, height)."""
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise AssertionError("not a PNG (bad signature)")
    pos, kinds, width, height = 8, [], 0, 0
    while pos < len(data):
        if pos + 8 > len(data):
            raise AssertionError("truncated PNG chunk header")
        length, kind = struct.unpack(">I4s", data[pos : pos + 8])
        end = pos + 8 + length
        if end + 4 > len(data):
            raise AssertionError("truncated PNG chunk")
        body = data[pos + 8 : end]
        (crc,) = struct.unpack(">I", data[end : end + 4])
        if zlib.crc32(kind + body) & 0xFFFFFFFF != crc:
            raise AssertionError(f"bad PNG CRC in {kind!r}")
        kinds.append(kind)
        if kind == b"IHDR":
            width, height = struct.unpack(">II", body[:8])
        pos = end + 4
    if not kinds or kinds[0] != b"IHDR" or kinds[-1] != b"IEND" or b"IDAT" not in kinds:
        raise AssertionError("PNG chunk structure is invalid")
    if width <= 0 or height <= 0:
        raise AssertionError("PNG has no pixels")
    return width, height


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# ----------------------------------------------------------------------------- fake gateway


class FakeVideoGateway:
    """In-process muse2api VIDEO contract over real HTTP (www222fff payload profile).

    Shapes follow ``tests/test_muse2api_contract.py`` (recorded from muse2api 0.2.0):
    ``POST /v1/videos`` -> task view, ``GET /v1/videos/{id}`` -> ``processing`` then
    ``succeeded`` with ``result.url`` -> ``GET /v1/media/{id}.mp4``. The served bytes depend on
    the requested model: ``PLACEHOLDER_MODEL`` serves the mock driver's non-playable placeholder,
    every other model serves ``media`` (a real MP4).
    """

    PLACEHOLDER_MODEL = "muse-video-placeholder"

    def __init__(self, *, key: str, media: bytes, processing_polls: int = 1) -> None:
        self._key = key
        self.media = media
        self.processing_polls = processing_polls
        self.lock = threading.Lock()
        self.video_posts: list[dict[str, Any]] = []
        self.tasks: dict[str, dict[str, Any]] = {}
        self.paths_seen: list[str] = []
        self.unauthorized_requests = 0
        self.base_url = ""
        self._server: ThreadingHTTPServer | None = None

    # -- test-side accessors -------------------------------------------------
    def posts_for(self, idempotency_key: str) -> list[dict[str, Any]]:
        with self.lock:
            return [p for p in self.video_posts if p["idempotency_key"] == idempotency_key]

    def polls(self, task_id: str) -> int:
        with self.lock:
            return int(self.tasks[task_id]["polls"])

    # -- HTTP ----------------------------------------------------------------
    def _view(self, task_id: str, task: dict[str, Any]) -> dict[str, Any]:
        base = {
            "id": task_id, "object": "video", "created_at": 1, "model": task["model"],
            "error": None,
        }
        if task["polls"] <= self.processing_polls:
            return {**base, "status": "processing", "progress": 40, "result": None}
        return {
            **base, "status": "succeeded", "progress": 100,
            "result": {
                "url": f"{self.base_url}/v1/media/{task_id}.mp4", "mime": "video/mp4",
                "width": None, "height": None,
            },
        }

    def start(self) -> None:
        gateway = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _send(self, status: int, payload: Any, content_type: str = "application/json") -> None:
                body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _authorized(self) -> bool:
                if self.headers.get("Authorization") == f"Bearer {gateway._key}":
                    return True
                with gateway.lock:
                    gateway.unauthorized_requests += 1
                self._send(401, {"error": {"message": "invalid key"}})
                return False

            def do_GET(self) -> None:  # noqa: N802
                path = self.path.split("?", 1)[0]
                with gateway.lock:
                    gateway.paths_seen.append(f"GET {path}")
                if path == "/healthz":
                    self._send(200, {"status": "ok"})
                    return
                if path == "/readyz":
                    self._send(200, {
                        "ready": True, "version": "offline-fake",
                        "driver": {"driver": "offline-fake", "ok": True},
                        "accounts": {"total": 1, "available": 1, "invalid": 0},
                    })
                    return
                if not self._authorized():
                    return
                if path == "/v1/models":
                    self._send(200, {"object": "list", "data": [
                        {"id": DEFAULT_VIDEO_MODEL, "object": "model"},
                        {"id": gateway.PLACEHOLDER_MODEL, "object": "model"},
                        {"id": "muse-image", "object": "model"},
                    ]})
                    return
                if path.startswith("/v1/media/") and path.endswith(".mp4"):
                    task_id = path[len("/v1/media/") : -len(".mp4")]
                    with gateway.lock:
                        task = gateway.tasks.get(task_id)
                    if task is None:
                        self._send(404, {"error": {"message": "unknown media"}})
                        return
                    payload = PLACEHOLDER_MP4 if task["model"] == gateway.PLACEHOLDER_MODEL else gateway.media
                    self._send(200, payload, "video/mp4")
                    return
                prefix = "/v1/videos/"
                if path.startswith(prefix):
                    task_id = path[len(prefix):]
                    with gateway.lock:
                        task = gateway.tasks.get(task_id)
                        if task is None:
                            self._send(404, {"error": {"message": "unknown task"}})
                            return
                        task["polls"] += 1
                        view = gateway._view(task_id, task)
                    self._send(200, view)
                    return
                self._send(404, {"error": {"message": "not found"}})

            def do_POST(self) -> None:  # noqa: N802
                path = self.path.split("?", 1)[0]
                with gateway.lock:
                    gateway.paths_seen.append(f"POST {path}")
                if not self._authorized():
                    return
                if path != "/v1/videos":
                    self._send(404, {"error": {"message": "not found"}})
                    return
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length) or b"{}")
                duration = body.get("duration")
                if (
                    not isinstance(duration, int) or isinstance(duration, bool) or not 1 <= duration <= 60
                    or not isinstance(body.get("size"), str) or not body.get("model") or not body.get("prompt")
                ):
                    self._send(422, {"error": {"message": "invalid www222fff video request"}})
                    return
                task_id = f"vid_{uuid.uuid4().hex[:12]}"
                with gateway.lock:
                    gateway.tasks[task_id] = {"model": str(body["model"]), "polls": 0}
                    gateway.video_posts.append(
                        {"idempotency_key": self.headers.get("Idempotency-Key", ""), "body": body, "task_id": task_id}
                    )
                self._send(200, {
                    "id": task_id, "object": "video", "status": "queued", "progress": 0,
                    "created_at": 1, "model": body["model"], "result": None, "error": None,
                })

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self.base_url = f"http://127.0.0.1:{self._server.server_address[1]}"
        threading.Thread(target=self._server.serve_forever, name="fake-muse2api-video", daemon=True).start()

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()


# ----------------------------------------------------------------------------- report


def git_state() -> dict[str, Any]:
    def run(*args: str) -> str | None:
        try:
            proc = subprocess.run(["git", *args], cwd=REPO_ROOT, capture_output=True, timeout=15)
        except (OSError, subprocess.SubprocessError):
            return None
        return proc.stdout.decode(errors="replace").strip() if proc.returncode == 0 else None

    sha = run("rev-parse", "HEAD")
    status = run("status", "--porcelain")
    return {"sha": sha or "unknown", "dirty": None if status is None else bool(status)}


def resolve_report_dir(env: Mapping[str, str], mode: str, now: datetime | None = None) -> Path:
    configured = (env.get("LIVE_E2E_REPORT_DIR") or "").strip()
    if configured:
        return Path(configured).expanduser()
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")
    return ORCHESTRATOR_DIR / ".live-e2e-reports" / f"{stamp}-{mode}"


@dataclass
class RunReport:
    """Evidence of one run. Only whitelisted, already-redacted values may be added."""

    mode: str
    data: dict[str, Any] = field(default_factory=dict)
    stages: dict[str, float] = field(default_factory=dict)
    started_utc: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat(timespec="seconds"))

    @contextmanager
    def stage(self, name: str) -> Iterator[None]:
        started = time.perf_counter()
        try:
            yield
        finally:
            self.stages[name] = round(time.perf_counter() - started, 3)

    def to_json(self) -> dict[str, Any]:
        return {
            "date_utc": self.started_utc,
            "mode": self.mode,
            "orchestrator_git": git_state(),
            "ffmpeg": ffmpeg_version_line(),
            "stage_seconds": self.stages,
            **self.data,
        }

    def to_markdown(self) -> str:
        doc = self.to_json()
        lines = [
            f"# Pipeline E2E report ({doc['mode']})",
            "",
            f"- Result: **{doc.get('result', 'unknown')}**",
            f"- Date (UTC): {doc['date_utc']}",
            f"- Orchestrator git: `{doc['orchestrator_git']['sha']}` (dirty: {doc['orchestrator_git']['dirty']})",
            f"- Gateway host: `{doc.get('gateway_host')}`",
            f"- Gateway /readyz (public fields): `{json.dumps(doc.get('gateway_readyz'), sort_keys=True)}`",
            f"- Model: `{doc.get('model')}`",
            f"- Duration requested / actual (s): {doc.get('requested_duration_seconds')} / "
            f"{doc.get('actual_clip_duration_seconds')}",
            f"- ffmpeg: {doc['ffmpeg']}",
        ]
        if doc.get("error"):
            lines += ["", "## Failure", "", "```", str(doc["error"]), "```"]
        lines += ["", "## Stage timings (s)", "", "| Stage | Seconds |", "| --- | --- |"]
        lines += [f"| {name} | {seconds} |" for name, seconds in doc["stage_seconds"].items()]
        skip = {"date_utc", "mode", "orchestrator_git", "ffmpeg", "stage_seconds", "result", "error",
                "gateway_host", "gateway_readyz", "model", "requested_duration_seconds",
                "actual_clip_duration_seconds"}
        lines += ["", "## Details", "", "```json", json.dumps(
            {k: v for k, v in doc.items() if k not in skip}, indent=2, sort_keys=True, default=str), "```", ""]
        return "\n".join(lines)

    def write(self, directory: Path, *secrets: Secret | str | None) -> tuple[Path, Path]:
        """Write ``report.md`` + ``report.json``; every secret is scrubbed from the text."""
        directory.mkdir(parents=True, exist_ok=True)
        md_path, json_path = directory / "report.md", directory / "report.json"
        md_path.write_text(redact(self.to_markdown(), *secrets), encoding="utf-8")
        json_path.write_text(
            redact(json.dumps(self.to_json(), indent=2, sort_keys=True, default=str), *secrets) + "\n",
            encoding="utf-8",
        )
        return md_path, json_path


_READYZ_STR_LIMIT = 64


def public_readyz_fields(payload: Any) -> dict[str, Any]:
    """Whitelist of ``/readyz`` fields that are safe to record (no account ids, no cookie data)."""
    if not isinstance(payload, dict):
        return {}
    out: dict[str, Any] = {}
    if isinstance(payload.get("ready"), bool):
        out["ready"] = payload["ready"]
    version = payload.get("version")
    if isinstance(version, str):
        out["version"] = version[:_READYZ_STR_LIMIT]
    driver = payload.get("driver")
    if isinstance(driver, dict):
        if isinstance(driver.get("driver"), str):
            out["driver"] = driver["driver"][:_READYZ_STR_LIMIT]
        if isinstance(driver.get("ok"), bool):
            out["driver_ok"] = driver["ok"]
    accounts = payload.get("accounts")
    if isinstance(accounts, dict) and isinstance(accounts.get("available"), int) and not isinstance(
        accounts.get("available"), bool
    ):
        out["accounts_available"] = accounts["available"]
    return out
