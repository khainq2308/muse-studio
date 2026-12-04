"""Intra-clip check of one take, the pilot of docs/CHARACTER_DNA_SPEC.md 9.6 (step 1D, D12).

Frames are sampled deterministically (``services/clip_sampling.py``), extracted with FFmpeg and each
judged by the identity group of the frame check (``FrameQcService.identity``): the same rules on what
each sample shows, the props as they are at any moment of the shot, and the regions the beat at that
moment names only for timing notes. Rules that pass on one sample and fail on a later one are drift.

A pilot: the result is returned, not stored, and it never claims the clip is checked as a whole
(``coverage: partial`` lists the beats not sampled). It costs one or two chat calls per sample, plus
one when shapes are compared; no image is generated.
"""
from __future__ import annotations

import asyncio
import base64
import dataclasses
import io
import tempfile
from collections.abc import Awaitable, Callable
from typing import Any

from PIL import Image

from muse_media.boundary_frames import extract_frames_at
from muse_media.probe import MediaProcessingError
from muse_orchestrator.application.frame_qc_service import DEFAULT_QC_MODEL, FrameQcService
from muse_orchestrator.application.script_normalization_service import _chat_provider
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import SecretRedactor, settings
from muse_orchestrator.core.security import vault
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ShotRecord
from muse_orchestrator.providers.base import ProviderFailure
from muse_orchestrator.services import rule_check
from muse_orchestrator.services.asset_storage import LocalAssetStorage
from muse_orchestrator.services.clip_sampling import DEFAULT_CAP, beat_at, drift, parse_beats, sample_plan
from muse_orchestrator.services.continuity_state import scene_carried, scene_neighbours
from muse_orchestrator.services.frame_qc import qc_location
from muse_orchestrator.services.screen_direction import for_cast
from muse_orchestrator.services.shot_context import check_selection, load_shot_context
from muse_orchestrator.services.shot_state import derived_regions


def _data_uri(path: str) -> str:
    """A sampled PNG as a JPEG data URI (a fraction of the PNG's size for the chat request)."""
    with Image.open(path) as image:
        buffer = io.BytesIO()
        image.convert("RGB").save(buffer, format="JPEG", quality=90)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


class ClipCheckService:
    def __init__(
        self,
        repository: StudioRepository,
        *,
        provider_factory: Callable[[Any], Any] = _chat_provider,
        extractor: Callable[..., Any] = extract_frames_at,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.repository = repository
        self.provider_factory = provider_factory
        self.extractor = extractor
        self.frames = FrameQcService(repository, provider_factory=provider_factory, sleep=sleep)

    async def check_take(
        self, project_id: str, take_id: str, *, connection_id: str, model_id: str | None = None, cap: int = DEFAULT_CAP,
    ) -> dict[str, Any]:
        take = await self.repository.get_shot_take(take_id)
        if take is None or take.project_id != project_id:
            raise ApplicationError(404, "Take không tồn tại.")
        connection = await self.repository.get_connection(connection_id)
        if connection is None or not connection.enabled or connection.provider_type != "muse2api":
            raise ApplicationError(422, "Kiểm tra clip cần connection muse2api đang bật.",
                                   category="qc_connection_unsupported", retryable=False)
        video = await self.repository.get_asset(take.asset_id)
        if video is None:
            raise ApplicationError(404, "Video của take không tồn tại.")
        session = self.repository.session
        shot = await session.get(ShotRecord, take.shot_id)
        if shot is None:
            raise ApplicationError(404, "Shot của take không tồn tại.")
        entries = {e.code_name: e for e in await self.repository.list_story_bible_entries(project_id)}
        _previous, master_frame = await scene_neighbours(self.repository, shot)
        _continuity, direction = await scene_carried(self.repository, shot)
        characters = [(c, e.display_name) for c, e in entries.items() if e.entry_type == "character"]
        context, profiles, _names = await load_shot_context(
            self.repository, shot, entries,
            for_cast(direction, [(c, n) for c, n in characters if c in (shot.subject_codes or [])], characters),
        )
        location = qc_location(shot, entries, master_frame)
        selection = check_selection(context, shot, entries, master_frame, set_checked=location is not None)
        # Frame 0 shows the props as the shot starts; later samples, as they are during the shot.
        plans = {opening: rule_check.plan(
            self.frames.identity_people(shot, context, entries, profiles, selection, opening=opening),
            shot.composition or "", shot.action or "") for opening in (True, False)}
        plan = plans[False]
        if plan is None or plans[True] is None:
            return {"take_id": take_id, "shot_id": shot.id, "skipped": "no character in reach has applicable approved rules"}

        beats = parse_beats(shot.action or "")
        prop_words = [str(entries[c].display_name) for c in shot.prop_codes or [] if c in entries]
        prop_words += [p.description.split()[-1] for profile in profiles.values() for p in profile.signature_props
                       if p.description]
        sampling = sample_plan(float(shot.duration_seconds or 0), beats, prop_words, cap)
        path = LocalAssetStorage(settings.media_root).resolve_safe_path(video.storage_rel_path)
        provider = self.provider_factory(connection)
        model = model_id or DEFAULT_QC_MODEL
        results: list[dict[str, Any]] = []
        stopped = ""
        with tempfile.TemporaryDirectory(prefix="clip-check-") as workdir:
            try:
                frames = await asyncio.to_thread(self.extractor, path, workdir, [s.time for s in sampling.samples])
            except MediaProcessingError as exc:
                raise ApplicationError(422, f"Không trích được khung từ video: {exc}", category="clip_frames_failed",
                                       retryable=False) from exc
            for sample, frame in zip(sampling.samples, frames):
                moment = self._at(plans[sample.time <= 0], shot, context, beats, sample.time)
                try:
                    uri = await asyncio.to_thread(_data_uri, frame.path)
                    identity = await self.frames.identity(provider, moment, uri, model, None, sample.time)
                except ValueError as exc:
                    # One unreadable answer fails this sample, not the take.
                    identity = {"error": f"identity check: {exc}"[:300], "rules": [], "review": True}
                except ProviderFailure as exc:
                    # The provider is down: keep the samples already judged and stop.
                    stopped = f"[{exc.category.value}] {exc.message}"[:300]
                    break
                results.append({"time": sample.time, "reason": sample.reason, "frame_index": frame.frame_index,
                                "beat": sample.beat.label() if sample.beat else None, **identity})
        rules = [r for item in results for r in item["rules"]]
        out = {
            "take_id": take_id, "shot_id": shot.id, "model_id": model, **sampling.record(), "results": results,
            "drift": drift(rules),
            "review": bool(stopped) or any(item["review"] for item in results),
        }
        if stopped:
            # Samples not judged: the check is partial whatever the sampling said.
            out.update(coverage="partial", stopped=SecretRedactor.redact_text(stopped, self._secrets(connection)))
        return out

    @staticmethod
    def _secrets(connection: Any) -> list[str]:
        return [vault.decrypt(connection.encrypted_api_key) or ""]

    @staticmethod
    def _at(plan: rule_check.Plan, shot: Any, context: Any, beats: list[Any], time: float) -> rule_check.Plan:
        """The plan with each character's planned regions at ``time``: what the beat then names (the
        opening state at 0 s), so a region expected then but not shown gets a timing note."""
        beat = beat_at(beats, time)
        text = (shot.action_start or "") if time <= 0 else (beat.text if beat else "")
        people = []
        for person in plan.people:
            character = context.effective.characters.get(person.code)
            if character is None:
                people.append(person)
                continue
            planned = derived_regions(shot.shot_size or "", shot.composition or "", text,
                                      character.camera_view, character.head_turn)
            people.append(dataclasses.replace(person, planned=planned))
        return dataclasses.replace(plan, people=people)
