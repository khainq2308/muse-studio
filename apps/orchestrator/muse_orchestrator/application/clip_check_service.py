"""Intra-clip check of one take, the pilot of docs/CHARACTER_DNA_SPEC.md 9.6 (step 1D, D12).

Frames are sampled deterministically (``services/clip_sampling.py``), extracted with FFmpeg and each
judged by the identity group of the frame check (``FrameQcService.identity``): the same rules on what
each sample shows, the props as they are at any moment of the shot, and the regions the beat at that
moment names only for timing notes. Rules that pass on one sample and fail on a later one are drift.

``check_take`` is the rules pilot: it returns its result and never claims the clip is checked as a
whole (``coverage: partial`` lists the beats not sampled). It costs one or two chat calls per sample,
plus one when shapes are compared; no image is generated.

``stage`` and ``run_staged`` make it an operator check stored on the take (``shot_takes.clip_check``,
migration 0021): the rules pilot when a cast member has approved DNA rules, otherwise a comparison of
three sampled frames with the cast's reference images (``services/clip_identity.py``), which works for
every project. Either way the take's verdict is its worst sample, and it only recommends.
"""
from __future__ import annotations

import asyncio
import base64
import dataclasses
import io
import logging
import tempfile
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from PIL import Image

from muse_media.boundary_frames import extract_frames_at
from muse_media.probe import MediaProcessingError, probe_video
from muse_orchestrator.application.frame_qc_service import DEFAULT_QC_MODEL, QC_JSON_ONLY_RETRY, FrameQcService
from muse_orchestrator.application.script_normalization_service import _chat_provider
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import SecretRedactor, settings
from muse_orchestrator.core.security import vault
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ShotRecord, ShotTakeRecord
from muse_orchestrator.providers.base import ProviderFailure
from muse_orchestrator.services import rule_check
from muse_orchestrator.services.asset_storage import LocalAssetStorage
from muse_orchestrator.services import clip_identity
from muse_orchestrator.services.clip_sampling import DEFAULT_CAP, beat_at, drift, parse_beats, sample_plan
from muse_orchestrator.services.continuity_state import scene_carried, scene_neighbours
from muse_orchestrator.services.frame_qc import qc_cast, qc_location, qc_selected_images
from muse_orchestrator.services.generation_queue import GenerationQueueService
from muse_orchestrator.services.screen_direction import for_cast
from muse_orchestrator.services.shot_context import check_selection, load_shot_context
from muse_orchestrator.services.shot_state import derived_regions


logger = logging.getLogger(__name__)

# A queued or running check older than this is taken as lost (worker restart) and may be started again.
STALE_AFTER = timedelta(minutes=30)
IN_PROGRESS = ("queued", "running")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _in_progress(check: dict[str, Any] | None) -> bool:
    if not check or check.get("state") not in IN_PROGRESS:
        return False
    try:
        since = datetime.fromisoformat(str(check.get("started_at") or check.get("queued_at")))
    except ValueError:
        return False
    return datetime.now(timezone.utc) - since < STALE_AFTER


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

    async def stage(
        self, shot_id: str, take_id: str, *, connection_id: str, model_id: str | None = None,
    ) -> ShotTakeRecord:
        """Queue the check of one take; the caller schedules ``run_staged`` on the worker."""
        take = await self.repository.get_shot_take(take_id)
        if take is None or take.shot_id != shot_id:
            raise ApplicationError(404, "Take không tồn tại.")
        connection = await self.repository.get_connection(connection_id)
        if connection is None or not connection.enabled or connection.provider_type != "muse2api":
            raise ApplicationError(422, "Kiểm tra clip cần connection muse2api đang bật.",
                                   category="qc_connection_unsupported", retryable=False)
        video = await self.repository.get_asset(take.asset_id)
        if video is None or not str(video.mime_type).startswith("video/"):
            raise ApplicationError(404, "Video của take không tồn tại.")
        if _in_progress(take.clip_check):
            raise ApplicationError(409, "Take này đang được kiểm tra.", category="check_in_progress", retryable=True)
        take.clip_check = {"state": "queued", "connection_id": connection.id,
                           "model_id": model_id or DEFAULT_QC_MODEL, "queued_at": _now()}
        await self.repository.session.commit()
        return take

    async def run_staged(self, take_id: str) -> str:
        """Worker entry point: run a queued check and store it on the take; return the final state."""
        session = self.repository.session
        take = await self.repository.get_shot_take(take_id)
        check = dict((take.clip_check if take is not None else None) or {})
        if take is None or check.get("state") != "queued":
            return str(check.get("state") or "missing")
        take.clip_check = {**check, "state": "running", "started_at": _now()}
        await session.commit()
        connection = await self.repository.get_connection(str(check.get("connection_id")))
        try:
            if connection is None or not connection.enabled:
                raise ApplicationError(422, "Connection không còn dùng được.")
            result = await self._run(take, connection, str(check.get("model_id") or DEFAULT_QC_MODEL))
        except (ApplicationError, ProviderFailure, MediaProcessingError, ValueError) as exc:
            message = exc.message if isinstance(exc, ProviderFailure) else str(exc)
            secrets = self._secrets(connection) if connection is not None else []
            return await self._store(take_id, {**check, "state": "failed", "checked_at": _now(),
                                               "error": SecretRedactor.redact_text(str(message), secrets)[:500]})
        except Exception:  # noqa: BLE001 - never leave a take "running"
            logger.exception("Clip check of take %s failed", take_id)
            return await self._store(take_id, {**check, "state": "failed", "checked_at": _now(),
                                               "error": "Unexpected clip check error."})
        return await self._store(take_id, {**check, "state": "done", "checked_at": _now(), **result})

    async def release_unscheduled(self, take_id: str) -> ShotTakeRecord | None:
        """A check staged but never scheduled (queue unreachable) fails now instead of blocking the take."""
        take = await self.repository.get_shot_take(take_id)
        check = dict((take.clip_check if take is not None else None) or {})
        await self._store(take_id, {**check, "state": "failed", "checked_at": _now(),
                                    "error": "The check could not be scheduled; start it again."})
        return await self.repository.get_shot_take(take_id)

    async def _store(self, take_id: str, check: dict[str, Any]) -> str:
        session = self.repository.session
        await session.rollback()
        take = await self.repository.get_shot_take(take_id)
        if take is None:
            return "missing"
        take.clip_check = check
        await session.commit()
        return str(check["state"])

    async def _run(self, take: Any, connection: Any, model: str) -> dict[str, Any]:
        """The rules pilot when approved rules apply, else the reference comparison."""
        rules = await self.check_take(take.project_id, take.id, connection_id=connection.id, model_id=model)
        if "skipped" not in rules:
            samples = [
                {"time": item["time"], "verdict": "review" if item.get("review") else "pass",
                 "issues": [f"{item['time']:.1f}s: {r.get('character')} {r.get('rule_id')}: {r.get('status')}"
                            for r in item.get("rules", []) if r.get("status") in ("fail", "uncertain")]}
                for item in rules["results"]
            ]
            drifted = [f"{d['character']} {d['rule_id']}: đạt ở {d['passed_at']}s, hỏng ở {d['failed_at']}s"
                       for d in rules["drift"]]
            verdict = clip_identity.take_verdict(samples)
            return {"method": "rules", "samples": samples, "coverage": rules.get("coverage"),
                    "verdict": "review" if rules["review"] or drifted else verdict["verdict"],
                    "issues": [*drifted, *verdict["issues"]], "worst_time": verdict["worst_time"],
                    **({"stopped": rules["stopped"]} if rules.get("stopped") else {})}
        return await self._reference_check(take, connection, model)

    async def _reference_check(self, take: Any, connection: Any, model: str) -> dict[str, Any]:
        session = self.repository.session
        shot = await session.get(ShotRecord, take.shot_id)
        video = await self.repository.get_asset(take.asset_id)
        if shot is None or video is None:
            raise ApplicationError(404, "Shot hoặc video của take không tồn tại.")
        entries = {e.code_name: e for e in await self.repository.list_story_bible_entries(take.project_id)}
        cast = qc_cast(shot, entries)
        if not cast:
            return {"method": clip_identity.METHOD, "samples": [], "verdict": "pass", "issues": [],
                    "worst_time": None, "coverage": "none", "note": "the shot names no Story Bible character"}
        _continuity, direction = await scene_carried(self.repository, shot)
        characters = [(c, e.display_name) for c, e in entries.items() if e.entry_type == "character"]
        context, _profiles, _names = await load_shot_context(
            self.repository, shot, entries,
            for_cast(direction, [(c, n) for c, n in characters if c in (shot.subject_codes or [])], characters),
        )
        selection = check_selection(context, shot, entries, None, set_checked=False)
        labelled = [(label, ref) for label, ref in qc_selected_images(selection, entries, None) if ref]
        references = await GenerationQueueService.load_reference_data_uris(session, shot, [r for _l, r in labelled])
        allowed = clip_identity.allowed_writing(
            *(str(entries[code].immutable_traits or "") for code in shot.prop_codes or [] if code in entries),
            shot.action or "", shot.action_start or "", shot.action_end or "", shot.composition or "",
            shot.first_frame_prompt or "",
        )
        cast_lines = [(code, str(entry.display_name), " ".join(str(entry.immutable_traits or "").split())[:200])
                      for code, entry, _ref in cast]
        names = {code: str(entry.display_name) for code, entry, _ref in cast}
        path = LocalAssetStorage(settings.media_root).resolve_safe_path(video.storage_rel_path)
        probe = await asyncio.to_thread(probe_video, path)
        times = clip_identity.sample_times(float(probe.duration_seconds))
        provider = self.provider_factory(connection)
        samples: list[dict[str, Any]] = []
        stopped = ""
        with tempfile.TemporaryDirectory(prefix="clip-check-") as workdir:
            frames = await asyncio.to_thread(self.extractor, path, workdir, times)
            for frame in frames:
                prompt = clip_identity.sample_prompt(frame.time_seconds, cast_lines, [label for label, _r in labelled], allowed)
                content: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
                content += [{"type": "image_url", "image_url": {"url": uri}}
                            for uri in [await asyncio.to_thread(_data_uri, frame.path), *references]]
                messages: list[dict[str, Any]] = [{"role": "user", "content": content}]
                try:
                    reply = await self.frames._chat(provider, messages, model)
                    try:
                        sample = clip_identity.parse_sample(reply, list(names), names, frame.time_seconds, allowed)
                    except ValueError:
                        messages += [{"role": "assistant", "content": reply},
                                     {"role": "user", "content": QC_JSON_ONLY_RETRY}]
                        sample = clip_identity.parse_sample(
                            await self.frames._chat(provider, messages, model), list(names), names, frame.time_seconds, allowed)
                except ValueError as exc:
                    sample = {"time": frame.time_seconds, "verdict": "review", "characters": [],
                              "issues": [f"{frame.time_seconds:.1f}s: không đọc được câu trả lời ({exc})"[:300]]}
                except ProviderFailure as exc:
                    stopped = SecretRedactor.redact_text(f"[{exc.category.value}] {exc.message}", self._secrets(connection))[:300]
                    break
                samples.append({**sample, "frame_index": frame.frame_index})
        if stopped and not samples:
            raise ApplicationError(502, f"Không kiểm tra được mẫu nào: {stopped}")
        verdict = clip_identity.take_verdict(samples)
        out = {"method": clip_identity.METHOD, "samples": samples, **verdict,
               "coverage": "partial" if stopped else "full",
               "references": [label for label, _r in labelled]}
        if stopped:
            out.update(verdict="review", stopped=stopped)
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
