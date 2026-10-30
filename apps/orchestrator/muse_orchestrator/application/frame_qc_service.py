"""Check shot first frames against the Story Bible with the connection's vision chat model.

Staging marks each shot's ``first_frame_qc`` as queued for its current first frame; one ARQ job then
checks the shots one after another (chat shares the gateway account with image and video work).
A result describes only the frame it checked: a new first frame makes it stale.
"""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from muse_orchestrator.application.script_normalization_service import (
    BUSY_RETRY_DELAYS_SECONDS,
    _chat_provider,
)
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import SecretRedactor
from muse_orchestrator.core.security import vault
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ShotRecord
from muse_orchestrator.providers.base import ProviderFailure
from muse_orchestrator.services.continuity_state import scene_carried, scene_neighbours
from muse_orchestrator.services.screen_direction import for_cast
from muse_orchestrator.services.shot_context import check_selection, load_shot_context
from muse_orchestrator.services.frame_qc import (
    QC_VERSION,
    parse_verdict,
    qc_cast,
    qc_checklist,
    qc_expected_directions,
    qc_selected_images,
    qc_location,
    qc_prompt,
)
from muse_orchestrator.services.generation_queue import GenerationQueueService

logger = logging.getLogger(__name__)

DEFAULT_QC_MODEL = "muse-chat"
MAX_QC_BATCH = 100
QC_CHAT_TIMEOUT_SECONDS = 600
ACTIVE_QC_STATES = ("queued", "running")
# A check queued or running longer than this lost its worker job; it may be queued again (the
# Studio stops polling after the same window).
STALE_QC_AFTER = timedelta(minutes=30)
QC_JSON_ONLY_RETRY = "Your answer had no JSON object. Reply again with ONLY the JSON object described above."


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def qc_in_progress(qc: dict[str, Any], now: datetime | None = None) -> bool:
    """Whether a check is queued or running and still recent enough to finish."""
    if qc.get("state") not in ACTIVE_QC_STATES:
        return False
    try:
        since = datetime.fromisoformat(str(qc.get("started_at") or qc.get("queued_at")))
    except ValueError:
        return False
    return (now or datetime.now(timezone.utc)) - since < STALE_QC_AFTER


def qc_is_current(shot: Any) -> bool:
    """Whether the stored check describes the shot's current first frame."""
    qc = shot.first_frame_qc or {}
    return bool(shot.first_frame_asset_id) and qc.get("asset_id") == shot.first_frame_asset_id


class FrameQcService:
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

    async def stage(
        self,
        project_id: str,
        *,
        connection_id: str,
        model_id: str | None,
        shot_ids: list[str] | None,
        only_unchecked: bool,
    ) -> tuple[list[str], list[dict[str, str]]]:
        """Queue a check of each shot's first frame; return (queued shot ids, skipped)."""
        if await self.repository.get_project(project_id) is None:
            raise ApplicationError(404, "Project không tồn tại.")
        connection = await self.repository.get_connection(connection_id)
        if connection is None or not connection.enabled:
            raise ApplicationError(404, "Connection không tồn tại hoặc đã tắt.")
        if connection.provider_type != "muse2api":
            raise ApplicationError(
                422, "Kiểm tra khung đầu cần connection muse2api (model chat đọc ảnh).",
                category="qc_connection_unsupported", retryable=False,
            )
        shots = await self.repository.list_project_shots(project_id) or []
        wanted = set(shot_ids) if shot_ids is not None else None
        queued: list[str] = []
        skipped: list[dict[str, str]] = []
        for shot in shots:
            if wanted is not None and shot.id not in wanted:
                continue
            qc = shot.first_frame_qc or {}
            if not shot.first_frame_asset_id:
                skipped.append({"shot_id": shot.id, "reason": "no_first_frame"})
            elif qc_in_progress(qc):
                skipped.append({"shot_id": shot.id, "reason": "check_in_progress"})
            elif (only_unchecked and qc_is_current(shot) and qc.get("state") == "done"
                  and qc.get("qc_version") == QC_VERSION):
                skipped.append({"shot_id": shot.id, "reason": "already_checked"})
            else:
                queued.append(shot.id)
        if wanted is not None:
            known = {s.id for s in shots}
            skipped += [{"shot_id": sid, "reason": "not_found"} for sid in shot_ids or [] if sid not in known]
        if len(queued) > MAX_QC_BATCH:
            raise ApplicationError(
                422, f"Tối đa {MAX_QC_BATCH} khung đầu mỗi lần kiểm tra.",
                category="batch_too_large", retryable=False,
            )
        by_id = {s.id: s for s in shots}
        for shot_id in queued:
            shot = by_id[shot_id]
            shot.first_frame_qc = {
                "state": "queued",
                "asset_id": shot.first_frame_asset_id,
                "connection_id": connection.id,
                "model_id": model_id or DEFAULT_QC_MODEL,
                "queued_at": _now(),
            }
        await self.repository.commit_pipeline_changes()
        return queued, skipped

    async def run_batch(self, project_id: str, shot_ids: list[str]) -> dict[str, str]:
        """Worker entry point: check the queued shots one after another; return their final states."""
        states: dict[str, str] = {}
        for shot_id in shot_ids:
            try:
                states[shot_id] = await self._run_one(project_id, shot_id)
            except Exception:  # noqa: BLE001 - one shot never stops the batch
                logger.exception("First-frame QC of %s failed", shot_id)
                states[shot_id] = await self._fail(shot_id, "Unexpected QC error.")
        return states

    async def _run_one(self, project_id: str, shot_id: str) -> str:
        session = self.repository.session
        shot = await session.get(ShotRecord, shot_id)
        if shot is None or shot.project_id != project_id:
            return "missing"
        qc = dict(shot.first_frame_qc or {})
        if qc.get("state") != "queued":
            return str(qc.get("state") or "missing")
        if qc.get("asset_id") != shot.first_frame_asset_id:
            return await self._fail(shot_id, "The first frame changed before it was checked.")
        connection = await self.repository.get_connection(str(qc.get("connection_id")))
        if connection is None or not connection.enabled:
            return await self._fail(shot_id, "The connection is no longer usable.")
        shot.first_frame_qc = {**qc, "state": "running", "started_at": _now()}
        await session.commit()

        entries = {e.code_name: e for e in await self.repository.list_story_bible_entries(project_id)}
        cast = qc_cast(shot, entries)
        previous_end, master_frame = await scene_neighbours(self.repository, shot)
        location = qc_location(shot, entries, master_frame)
        continuity_state, screen_direction = await scene_carried(self.repository, shot)
        # The shot state's own position, eyeline and movement win over the carried text (spec 14.4).
        characters = [(c, e.display_name) for c, e in entries.items() if e.entry_type == "character"]
        context, _profiles, _names = await load_shot_context(
            self.repository, shot, entries,
            for_cast(screen_direction, [(c, n) for c, n in characters if c in (shot.subject_codes or [])], characters),
        )
        screen_direction = context.direction
        # The check policy of spec 6.4: identity images by importance; the scene master only when the
        # set is checked and at most one character is.
        selection = check_selection(context, shot, entries, master_frame, set_checked=location is not None)
        labelled = qc_selected_images(selection, entries, location)
        try:
            images = await GenerationQueueService.load_reference_data_uris(
                session, shot, [shot.first_frame_asset_id, *(ref for _label, ref in labelled)]
            )
        except ProviderFailure as exc:
            return await self._fail(shot_id, f"Could not load the images: {exc.message}")
        expected = qc_expected_directions(cast, screen_direction)
        checklist = qc_checklist(shot, continuity_state, location[1] if location else None, previous_end)
        content: list[dict[str, Any]] = [{
            "type": "text",
            "text": qc_prompt(shot, cast, continuity_state, screen_direction, location, previous_end, master_frame,
                              images=labelled),
        }]
        content += [{"type": "image_url", "image_url": {"url": uri}} for uri in images]

        provider = self.provider_factory(connection)
        secrets = [vault.decrypt(connection.encrypted_api_key) or ""]
        codes = [code for code, _entry, _ref in cast]
        messages: list[dict[str, Any]] = [{"role": "user", "content": content}]
        try:
            reply = await self._chat(provider, messages, str(qc["model_id"]))
            try:
                verdict = parse_verdict(reply, codes, expected, checklist, shot)
            except ValueError:
                # The model sometimes answers in prose; ask once more, in the same conversation.
                messages += [
                    {"role": "assistant", "content": reply},
                    {"role": "user", "content": QC_JSON_ONLY_RETRY},
                ]
                verdict = parse_verdict(
                    await self._chat(provider, messages, str(qc["model_id"])), codes, expected, checklist, shot
                )
        except ProviderFailure as exc:
            return await self._fail(shot_id, SecretRedactor.redact_text(f"[{exc.category.value}] {exc.message}", secrets))
        except ValueError as exc:
            return await self._fail(shot_id, str(exc))
        shot = await session.get(ShotRecord, shot_id)
        if shot is None:
            return "missing"
        shot.first_frame_qc = {**qc, "state": "done", "checked_at": _now(), **verdict,
                               "reference_selection": selection.record()}
        await session.commit()
        return "done"

    async def _chat(self, provider: Any, messages: list[dict[str, Any]], model_id: str) -> str:
        for delay in (*BUSY_RETRY_DELAYS_SECONDS, None):
            try:
                return await provider.chat_completion(messages, model_id, timeout=QC_CHAT_TIMEOUT_SECONDS)
            except ProviderFailure as exc:
                if not exc.retryable or delay is None:
                    raise
                await self.sleep(delay)
        raise AssertionError("unreachable")  # pragma: no cover

    async def _fail(self, shot_id: str, message: str) -> str:
        session = self.repository.session
        await session.rollback()
        shot = await session.get(ShotRecord, shot_id)
        if shot is not None:
            shot.first_frame_qc = {**(shot.first_frame_qc or {}), "state": "failed", "error": message[:500],
                                   "checked_at": _now()}
            await session.commit()
        return "failed"
