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
from muse_orchestrator.application.frame_qc_service import DEFAULT_QC_MODEL, FrameQcService
from muse_orchestrator.application.script_normalization_service import _chat_provider
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import settings
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ShotRecord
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
        people = self.frames.identity_people(shot, context, entries, profiles, selection, opening=False)
        plan = rule_check.plan(people, shot.composition or "", shot.action or "")
        if plan is None:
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
        with tempfile.TemporaryDirectory(prefix="clip-check-") as workdir:
            frames = await asyncio.to_thread(self.extractor, path, workdir, [s.time for s in sampling.samples])
            for sample, frame in zip(sampling.samples, frames):
                moment = self._at(plan, shot, context, beats, sample.time)
                try:
                    identity = await self.frames.identity(provider, moment, _data_uri(frame.path), model, None, sample.time)
                except ValueError as exc:
                    # One unreadable answer fails this sample, not the take.
                    identity = {"error": f"identity check: {exc}"[:300], "rules": [], "review": True}
                results.append({"time": sample.time, "reason": sample.reason, "frame_index": frame.frame_index,
                                "beat": sample.beat.label() if sample.beat else None, **identity})
        rules = [r for item in results for r in item["rules"]]
        return {
            "take_id": take_id, "shot_id": shot.id, "model_id": model, **sampling.record(), "results": results,
            "drift": drift(rules),
            "review": any(item["review"] for item in results),
        }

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
