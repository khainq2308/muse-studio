"""Script normalization jobs: any script -> MuseFlow v2 draft with the connection's chat model."""
from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import SecretRedactor
from muse_orchestrator.core.security import vault
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ScriptNormalizationJob
from muse_orchestrator.providers.base import ProviderFailure
from muse_orchestrator.providers.muse2api_adapter import Muse2ApiAdapter
from muse_orchestrator.services.script_normalizer import normalize_script
from muse_orchestrator.services.script_v2 import InheritedBible
from muse_orchestrator.services.script_parser import MAX_SCRIPT_CHARS

logger = logging.getLogger(__name__)

DEFAULT_CHAT_MODEL = "muse-chat"
# A running job that has not reported progress for this long is shown as stale (worker gone).
STALE_AFTER = timedelta(minutes=12)
# Waits between retries of one chat request while the gateway account is busy (e.g. a video
# generation holds it); about 10 minutes in total before the job fails.
BUSY_RETRY_DELAYS_SECONDS = (15, 30, 60, 90, 120, 150, 150)
_SPOKEN_LANGUAGES = {"vi": "Vietnamese", "en": "English", "ja": "Japanese"}

ChatProviderFactory = Callable[[Any], Muse2ApiAdapter]
Sleep = Callable[[float], Awaitable[None]]


def _chat_provider(connection: Any) -> Muse2ApiAdapter:
    return Muse2ApiAdapter(
        base_url=connection.base_url,
        api_key=vault.decrypt(connection.encrypted_api_key),
        timeout=connection.timeout_seconds,
    )


def is_stale(job: ScriptNormalizationJob, now: datetime | None = None) -> bool:
    if job.state not in ("queued", "running"):
        return False
    updated = job.updated_at if job.updated_at.tzinfo else job.updated_at.replace(tzinfo=timezone.utc)
    return (now or datetime.now(timezone.utc)) - updated > STALE_AFTER


class ScriptNormalizationService:
    def __init__(
        self,
        repository: StudioRepository,
        *,
        provider_factory: ChatProviderFactory = _chat_provider,
        sleep: Sleep = asyncio.sleep,
    ) -> None:
        self.repository = repository
        self.provider_factory = provider_factory
        self.sleep = sleep

    async def create_job(
        self, project_id: str, *, raw_content: str, connection_id: str, model_id: str | None
    ) -> ScriptNormalizationJob:
        if not await self.repository.get_project(project_id):
            raise ApplicationError(404, "Project không tồn tại.")
        if not raw_content.strip() or len(raw_content) > MAX_SCRIPT_CHARS:
            raise ApplicationError(422, f"Kịch bản phải có nội dung và tối đa {MAX_SCRIPT_CHARS} ký tự.")
        connection = await self.repository.get_connection(connection_id)
        if connection is None:
            raise ApplicationError(404, "Connection không tồn tại.")
        if connection.provider_type != "muse2api":
            raise ApplicationError(
                422,
                "Chuẩn hóa kịch bản cần một connection muse2api (model chat); provider mock không có chat.",
                category="normalizer_connection_unsupported",
                retryable=False,
            )
        if not connection.enabled:
            raise ApplicationError(422, "Connection đang bị tắt.", category="connection_disabled", retryable=False)
        job = ScriptNormalizationJob(
            id=f"nrm_{uuid.uuid4().hex[:10]}",
            project_id=project_id,
            connection_id=connection.id,
            model_id=(model_id or DEFAULT_CHAT_MODEL).strip()[:128],
            state="queued",
            source_content=raw_content,
            result_content="",
            issues_json=[],
            valid=False,
            progress_done=0,
            progress_total=0,
            requests=0,
        )
        self.repository.stage_pipeline_entity(job)
        await self.repository.commit_pipeline_changes()
        return job

    async def get_job(self, project_id: str, job_id: str) -> ScriptNormalizationJob:
        job = await self.repository.session.get(ScriptNormalizationJob, job_id)
        if job is None or job.project_id != project_id:
            raise ApplicationError(404, "Không tìm thấy lượt chuẩn hóa kịch bản.")
        return job

    async def run_job(self, job_id: str) -> str:
        """Worker entry point: run one queued job to succeeded/failed; return the final state."""
        session = self.repository.session
        job = await session.get(ScriptNormalizationJob, job_id)
        if job is None:
            return "missing"
        if job.state != "queued":
            return job.state
        project = await self.repository.get_project(job.project_id)
        connection = await self.repository.get_connection(job.connection_id)
        if project is None or connection is None or not connection.enabled:
            return await self._fail(job, "Project hoặc connection không còn dùng được.")
        job.state = "running"
        await session.commit()
        # A project with a Story Bible but no shots yet is a new episode of a series: the script
        # reuses its codes instead of defining them again (docs/SCRIPT_FORMAT_V2.md, Series).
        inherited = None
        if not await self.repository.has_project_pipeline_records(job.project_id, include_story_bible=False):
            entries = await self.repository.list_story_bible_entries(job.project_id)
            inherited = InheritedBible.from_entries(entries) if entries else None

        provider = self.provider_factory(connection)
        secrets = [vault.decrypt(connection.encrypted_api_key) or ""]

        async def chat(messages: list[dict[str, str]]) -> str:
            for attempt, delay in enumerate((*BUSY_RETRY_DELAYS_SECONDS, None)):
                try:
                    return await provider.chat_completion(messages, job.model_id)
                except ProviderFailure as exc:
                    if not exc.retryable or delay is None:
                        raise
                    logger.info("Chat busy for normalization %s (attempt %d); retrying", job.id, attempt + 1)
                    job.updated_at = datetime.now(timezone.utc)
                    await session.commit()
                    await self.sleep(delay)
            raise AssertionError("unreachable")  # pragma: no cover

        async def progress(done: int, total: int) -> None:
            job.progress_done, job.progress_total = done, total
            await session.commit()

        try:
            result = await normalize_script(
                job.source_content,
                chat,
                language=_SPOKEN_LANGUAGES.get(project.language, project.language),
                aspect_ratio=project.aspect_ratio,
                fps=project.fps,
                progress=progress,
                inherited=inherited,
            )
        except ProviderFailure as exc:
            return await self._fail(job, SecretRedactor.redact_text(f"[{exc.category.value}] {exc.message}", secrets))
        except Exception as exc:  # noqa: BLE001 - recorded on the job, never leaves it running
            logger.exception("Script normalization %s failed", job.id)
            return await self._fail(job, f"Unexpected normalizer error ({type(exc).__name__}).")
        job.result_content = result.content
        job.issues_json = result.issues
        job.valid = result.valid
        job.requests = result.requests
        job.state = "succeeded"
        job.finished_at = datetime.now(timezone.utc)
        await session.commit()
        return job.state

    async def _fail(self, job: ScriptNormalizationJob, message: str) -> str:
        job.state = "failed"
        job.error_message_redacted = message[:2000]
        job.finished_at = datetime.now(timezone.utc)
        await self.repository.session.commit()
        return job.state
