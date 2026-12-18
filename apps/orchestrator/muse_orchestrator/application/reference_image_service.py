"""Reference image jobs: generated Story Bible references and shot first frames (ADR-020).

A job renders one still with the connection's image model and attaches it to its target:
appended to a Story Bible entry's ``reference_asset_ids``, or set as a shot's
``first_frame_asset_id`` (the conditioning input of the shot's next video). No take is created.
"""
from __future__ import annotations

import asyncio
import re
import logging
import os
import uuid
from collections.abc import Awaitable, Callable, Iterable
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any

from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import SecretRedactor, settings
from muse_orchestrator.core.security import vault
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import Asset, ReferenceImageJob, ShotRecord, StoryBibleEntry
from muse_orchestrator.providers.base import ErrorCategory, ImageGenerationRequest, ProviderFailure, StoredMedia
from muse_orchestrator.providers.muse2api_adapter import CANCELLED_ERROR_CODE, Muse2ApiAdapter
from muse_orchestrator.services.asset_storage import AssetStorageError, LocalAssetStorage, media_rel_path
from muse_orchestrator.services.generation_queue import GenerationQueueService, verify_downloaded_artifact
from muse_orchestrator.services.continuity_state import scene_carried, scene_neighbours
from muse_orchestrator.services.screen_direction import for_cast
from muse_orchestrator.services.reference_selection import STILL_FIELD
from muse_orchestrator.services.set_design import (
    SetDesign,
    camera_sentence,
    find_camera,
    floor_plan_prompt,
    set_view_prompt,
    stored_set,
    walls_layout,
    with_set,
)
from muse_orchestrator.services.shot_context import (
    dna_blocks,
    load_shot_context,
    prop_lines,
    shot_set_camera,
    still_selection,
)
from muse_orchestrator.services.character_prompt import budget_for
from muse_orchestrator.application.script_normalization_service import _chat_provider
from muse_orchestrator.services.character_dna import DnaEditError, approved_values
from muse_orchestrator.services.character_references import add_candidate, migrating, record_check, stored_profile
from muse_orchestrator.services.sheet_check import (
    compare_prompt,
    comparison_pairs,
    describe_prompt,
    parse_comparison,
    parse_description,
)
from muse_orchestrator.services.sheet_prompts import (
    DEFAULT_PANELS,
    canonical_candidate_prompt,
    face_sheet_prompt,
    missing_for_sheets,
    prop_sheet_prompt,
    turnaround_prompt,
)
from muse_orchestrator.services.frame_edit import Region, first_frame_edit_prompt, mark_region
from muse_orchestrator.services.image_framing import crop_to_aspect
from muse_orchestrator.services.reference_prompts import (
    MAX_REFERENCE_IMAGES,
    REFERENCE_ENTRY_TYPES,
    bible_reference_prompt,
    reference_role_notes,
    shot_first_frame_prompt,
    style_reference_id,
    with_style_note,
    with_style_reference,
)

logger = logging.getLogger(__name__)

DEFAULT_IMAGE_MODEL = "muse-image"
TARGET_BIBLE_ENTRY = "bible_entry"
SHEET_CHECK_MODEL = "muse-chat"
SHEET_CHECK_TIMEOUT_SECONDS = 600.0
# Said on every sheet request: the canonical image is the design to copy, not a scene to redraw.
CANONICAL_NOTE = (
    "The attached character image (after the style image, if any) is the approved canonical design: copy its face, "
    "hair, colours and proportions exactly; only the views and the pose change."
)
TARGET_SHOT_FIRST_FRAME = "shot_first_frame"
# Set design (services/set_design.py): the floor plan of a location (target = entry id) and the view
# of one of its cameras (target = camera id).
TARGET_SET_PLAN = "set_plan"
TARGET_SET_VIEW = "set_view"
# A view prompt built by set_design.set_view_prompt names its camera this way.
_CAMERA_WORDS = re.compile(r"\bCamera \S+ stands\b")
MAX_PROMPT_CHARS = 8000
MAX_BATCH_JOBS = 100
# Same cap as the Story Bible API (api/pipeline.py MAX_REFERENCE_ASSETS).
MAX_ENTRY_REFERENCE_ASSETS = 32
# Waits between dispatch attempts while the gateway account is busy (a video or chat holds it).
BUSY_RETRY_DELAYS_SECONDS = (15, 30, 60, 90, 120, 150, 150)
# The gateway accepted the job but had no free account, so nothing was generated.
NO_ACCOUNT_ERROR_CODE = "no_account_available"
MAX_DISPATCHES = 3
# Fresh dispatches after the provider answered with a question instead of an image.
QUESTION_RETRIES = 1
# How long a job keeps the provider's conversation open for the operator's answer. The gateway
# gives up after 30 min (muse2api DEFAULT_INPUT_TIMEOUT); this is the worker's own bound.
INPUT_WAIT_SECONDS = 35 * 60
# States in which a job is still in flight (the worker owns it).
ACTIVE_STATES = frozenset({"queued", "running", "awaiting_input"})
POLL_INTERVAL_SECONDS = 5.0
POLL_TIMEOUT_SECONDS = 15 * 60
# A running job that has not reported progress for this long is shown as stale (worker gone).
STALE_AFTER = timedelta(minutes=5)
_REFERENCE_TOTAL_MAX_BYTES = 20 * 1024 * 1024

ImageProviderFactory = Callable[[Any], Any]
Sleep = Callable[[float], Awaitable[None]]


def _image_provider(connection: Any) -> Muse2ApiAdapter:
    return Muse2ApiAdapter(
        base_url=connection.base_url,
        api_key=vault.decrypt(connection.encrypted_api_key),
        timeout=connection.timeout_seconds,
    )


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def stale_job_ids(jobs: Iterable[ReferenceImageJob], now: datetime | None = None) -> set[str]:
    """Queued/running/awaiting-input jobs whose worker is gone.

    A running or awaiting-input job is stale once it has been silent for ``STALE_AFTER`` (the
    worker touches a job it waits on every poll). A queued job waits its
    turn (a batch renders one image at a time), so it is stale only when the project's queue
    shows no life: no running job reported within ``STALE_AFTER`` and no job finished within it.
    ``jobs`` should be the project's jobs of one target kind.
    """
    now = now or datetime.now(timezone.utc)
    jobs = list(jobs)

    def silent(job: ReferenceImageJob) -> bool:
        return now - _aware(job.updated_at) > STALE_AFTER

    queue_alive = any(
        (job.state in ("running", "awaiting_input") and not silent(job))
        or (job.finished_at is not None and now - _aware(job.finished_at) <= STALE_AFTER)
        for job in jobs
    )
    stale: set[str] = set()
    for job in jobs:
        if job.state in ("running", "awaiting_input") and silent(job):
            stale.add(job.id)
        elif job.state == "queued" and silent(job) and not queue_alive:
            stale.add(job.id)
    return stale


def _redacted_question(question: dict[str, Any] | None, secrets: list[str]) -> dict[str, Any] | None:
    if not question:
        return None
    return {
        "kind": question.get("kind") or "question",
        "text": SecretRedactor.redact_text(str(question.get("text") or ""), secrets),
        "options": [SecretRedactor.redact_text(str(option), secrets) for option in question.get("options") or []],
    }



# Shot-state lint that blocks every generation of the shot, its first frame included
# (docs/CHARACTER_DNA_SPEC.md 8.1.1, 8.3). Other linter blockers keep their own paths.
FIRST_FRAME_BLOCKERS = frozenset({"POV_SOURCE_MISSING", "PROP_DESTROYED"})


def first_frame_blockers(shot: Any) -> list[str]:
    return [
        str(issue.get("code")) for issue in shot.lint_report_json or []
        if isinstance(issue, dict) and issue.get("severity") == "blocker" and issue.get("code") in FIRST_FRAME_BLOCKERS
    ]


def _with_sniffed_image_mime(stored: StoredMedia) -> StoredMedia:
    """``stored`` with the image type its bytes really have, when the provider declared another.

    The asset's MIME must match its signature: the first-frame guard refuses any mismatch, so a
    WebP or PNG saved as ``image/jpeg`` could never be sent to a video model.
    """
    with open(stored.local_path, "rb") as stream:
        actual = LocalAssetStorage.sniff_image_mime(stream.read(16))
    if actual is None or actual == stored.mime_type:
        return stored
    logger.warning("Image declared %s is %s; storing it as %s", stored.mime_type, actual, actual)
    stored.mime_type = actual
    return stored

class _JobFailed(Exception):
    def __init__(self, message: str, question: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.question = question


class ReferenceImageService:
    def __init__(
        self,
        repository: StudioRepository,
        *,
        provider_factory: ImageProviderFactory = _image_provider,
        sleep: Sleep = asyncio.sleep,
        chat_provider_factory: Callable[[Any], Any] | None = None,
    ) -> None:
        self.repository = repository
        self.provider_factory = provider_factory
        self.sleep = sleep
        # The sheet check's vision chat (spec 9.5); the gateway connection of the image job.
        self.chat_provider_factory = chat_provider_factory or _chat_provider

    # --- create -------------------------------------------------------------------------

    async def create_bible_job(
        self,
        project_id: str,
        code_name: str,
        *,
        connection_id: str,
        model_id: str | None,
        prompt: str | None,
        reference_asset_ids: list[str] | None,
    ) -> ReferenceImageJob:
        project = await self._project(project_id)
        connection = await self._connection(connection_id)
        entry = await self.repository.get_story_bible_entry(project_id, code_name)
        if entry is None:
            raise ApplicationError(404, "Không tìm thấy mục Story Bible.")
        if entry.entry_type not in REFERENCE_ENTRY_TYPES:
            raise ApplicationError(
                422,
                "Chỉ tạo được ảnh tham chiếu cho nhân vật, bối cảnh hoặc đạo cụ.",
                category="reference_target_unsupported",
                retryable=False,
            )
        if len(entry.reference_asset_ids or []) >= MAX_ENTRY_REFERENCE_ASSETS:
            raise ApplicationError(
                422,
                f"Mục Story Bible đã có {MAX_ENTRY_REFERENCE_ASSETS} ảnh tham chiếu; xóa bớt trước khi tạo thêm.",
                category="too_many_reference_images",
                retryable=False,
            )
        style = await self._style(project_id)
        props = [
            name for e in await self.repository.list_story_bible_entries(project_id) if e.entry_type == "prop"
            for name in (e.display_name, e.code_name.removeprefix("prop_").replace("_", " "))
        ]
        text = (prompt or "").strip() or bible_reference_prompt(entry, style, props)
        text, refs = with_style_reference(
            text, list(dict.fromkeys(a for a in (reference_asset_ids or []) if a)), style
        )
        if len(refs) > MAX_REFERENCE_IMAGES:
            # The operator's images are never cut (spec 6.4): the request is refused instead.
            raise ApplicationError(
                422,
                f"Ảnh style và ảnh tham chiếu đã chọn vượt giới hạn {MAX_REFERENCE_IMAGES} ảnh; bỏ bớt ảnh.",
                category="operator_references_exceed_budget",
                retryable=False,
            )
        await self._validate_references(project_id, refs)
        return await self._stage(project, connection, model_id, TARGET_BIBLE_ENTRY, entry.id, text, refs)

    async def _set_entry(self, project_id: str, code_name: str) -> tuple[StoryBibleEntry, SetDesign]:
        entry = await self.repository.get_story_bible_entry(project_id, code_name)
        if entry is None or entry.entry_type != "location":
            raise ApplicationError(404, "Không tìm thấy bối cảnh trong Story Bible.")
        design = stored_set(entry.mutable_attributes)
        if design is None or not walls_layout(design):
            raise ApplicationError(
                422, "Bối cảnh chưa có bố cục theo từng bức tường; nhập bố cục trước khi sinh ảnh.",
                category="set_layout_missing", retryable=False,
            )
        return entry, design

    async def create_set_plan_job(
        self, project_id: str, code_name: str, *, connection_id: str, model_id: str | None, prompt: str | None,
    ) -> ReferenceImageJob:
        """Render the floor plan of a location from its wall-by-wall layout and its location sheet."""
        project = await self._project(project_id)
        connection = await self._connection(connection_id)
        entry, design = await self._set_entry(project_id, code_name)
        sheet = next((r for r in entry.reference_asset_ids or [] if r), None)
        text = (prompt or "").strip() or floor_plan_prompt(entry.display_name, design, has_reference=sheet is not None)
        text, refs = with_style_reference(text, [sheet] if sheet else [], await self._style(project_id))
        await self._validate_references(project_id, refs)
        return await self._stage(project, connection, model_id, TARGET_SET_PLAN, entry.id, text, refs)

    async def create_set_view_job(
        self, project_id: str, code_name: str, camera_id: str, *, connection_id: str, model_id: str | None,
        prompt: str | None,
    ) -> ReferenceImageJob:
        """Render the empty set seen from one camera, from the floor plan alone (P0: an earlier view
        sent with the plan was copied instead of turned)."""
        project = await self._project(project_id)
        connection = await self._connection(connection_id)
        entry, design = await self._set_entry(project_id, code_name)
        camera = find_camera(design, camera_id)
        if camera is None:
            raise ApplicationError(404, "Không tìm thấy máy quay trong bối cảnh này.")
        if not design.floor_plan_asset_id:
            raise ApplicationError(
                422, "Bối cảnh chưa có sơ đồ mặt bằng; sinh sơ đồ trước khi sinh ảnh góc nhìn.",
                category="set_plan_missing", retryable=False,
            )
        lighting = str((entry.mutable_attributes or {}).get("lighting_rule") or "")
        text = (prompt or "").strip() or set_view_prompt(entry.display_name, design, camera, lighting)
        text, refs = with_style_reference(text, [design.floor_plan_asset_id], await self._style(project_id))
        await self._validate_references(project_id, refs)
        return await self._stage(project, connection, model_id, TARGET_SET_VIEW, camera.id, text, refs)

    async def create_sheet_jobs(
        self,
        project_id: str,
        code_name: str,
        *,
        kind: str,
        connection_id: str,
        model_id: str | None,
        outfit_id: str | None = None,
        prop_id: str | None = None,
        panels: list[str] | None = None,
        count: int = 1,
    ) -> list[ReferenceImageJob]:
        """Stage jobs drawing a typed reference of a version-2 character (spec 6.2, 6.5): canonical
        candidates (up to three), a face sheet, an outfit's turnaround or a signature prop's sheet. Each
        result joins ``references[]`` as a candidate for the operator; nothing is approved here."""
        project = await self._project(project_id)
        connection = await self._connection(connection_id)
        entry = await self.repository.get_story_bible_entry(project_id, code_name)
        if entry is None or entry.entry_type != "character":
            raise ApplicationError(404, "Không tìm thấy nhân vật trong Story Bible.")
        profile = stored_profile(entry.mutable_attributes)
        if profile is None:
            raise ApplicationError(409, "Nhân vật chưa nâng cấp lên DNA v2.", category="dna_not_upgraded", retryable=False)
        if not profile.references:
            raise ApplicationError(
                409, "Nhập ảnh tham chiếu hiện có trước (/dna/references/import-legacy).",
                category="dna_references_not_imported", retryable=False,
            )
        missing = missing_for_sheets(profile, kind)
        if kind == "turnaround":
            outfit_id = outfit_id or profile.active_outfit_id
            if outfit_id not in {o.id for o in profile.outfits}:
                raise ApplicationError(422, f"Không có trang phục '{outfit_id}'.", category="dna_reference_invalid", retryable=False)
        if kind == "prop_sheet":
            approved = approved_values(profile)
            if not prop_id or f"signature_props.{prop_id}" not in approved:
                missing.append(f"an approved signature prop '{prop_id}'")
        if missing:
            raise ApplicationError(
                409, "Chưa đủ dữ liệu đã duyệt để vẽ sheet: " + "; ".join(missing) + ".",
                category="dna_sheet_not_ready", retryable=False,
            )
        style = await self._style(project_id)
        if kind == "canonical":
            prompt, refs = canonical_candidate_prompt(profile, entry.display_name), []
        else:
            canonical = next(r.asset_id for r in profile.references if r.kind == "canonical" and r.status == "approved")
            refs = [canonical]
            prompt = (face_sheet_prompt(profile, entry.display_name, panels or DEFAULT_PANELS) if kind == "face_sheet"
                      else turnaround_prompt(profile, entry.display_name, outfit_id or profile.active_outfit_id)
                      if kind == "turnaround" else prop_sheet_prompt(profile, entry.display_name, prop_id or ""))
            prompt = f"{CANONICAL_NOTE}\n{prompt}"
        prompt, refs = with_style_reference(prompt, refs, style)
        await self._validate_references(project_id, refs)
        spec = {"kind": kind, "outfit_id": outfit_id if kind == "turnaround" else None,
                "prop_id": prop_id if kind == "prop_sheet" else None,
                "panels": list(panels or DEFAULT_PANELS) if kind == "face_sheet" else None}
        jobs = []
        for _ in range(count if kind == "canonical" else 1):
            job = await self._stage(project, connection, model_id, TARGET_BIBLE_ENTRY, entry.id, prompt, refs, commit=False)
            job.sheet = spec
            jobs.append(job)
        await self.repository.commit_pipeline_changes()
        return jobs

    async def create_shot_first_frame_job(
        self,
        project_id: str,
        shot_id: str,
        *,
        connection_id: str,
        model_id: str | None,
        prompt: str | None,
        fix_note: str | None = None,
    ) -> ReferenceImageJob:
        project = await self._project(project_id)
        connection = await self._connection(connection_id)
        shot = await self.repository.get_shot(shot_id)
        if shot is None or shot.project_id != project_id:
            raise ApplicationError(404, "Shot không tồn tại.")
        if shot.continuity_mode == "frame_chain" and shot.previous_shot_id:
            raise ApplicationError(
                422,
                "Shot nối khung lấy khung đầu từ khung cuối của shot trước; không tạo ảnh khung đầu riêng.",
                category="first_frame_from_upstream",
                retryable=False,
            )
        blockers = first_frame_blockers(shot)
        if blockers:
            raise ApplicationError(
                422,
                f"Shot còn lỗi chặn từ shot state ({', '.join(blockers)}); sửa trước khi tạo khung đầu.",
                category="shot_state_blocked",
                retryable=False,
            )
        entries, style = await self._bible(project_id)
        return await self._stage_first_frame(
            project, connection, model_id, shot, entries, style, prompt, fix_note=fix_note
        )

    async def create_shot_first_frame_edit_job(
        self,
        project_id: str,
        shot_id: str,
        *,
        connection_id: str,
        model_id: str | None,
        instruction: str,
        region: Region | None,
    ) -> ReferenceImageJob:
        """Redraw the shot's first frame with one change (frame_edit.py): the current frame is the
        first reference and the only image a plain edit sends; a region adds a copy of the frame with
        a red box. The result replaces the first frame like any first-frame job. One image generation."""
        project = await self._project(project_id)
        connection = await self._connection(connection_id)
        shot = await self.repository.get_shot(shot_id)
        if shot is None or shot.project_id != project_id:
            raise ApplicationError(404, "Shot không tồn tại.")
        if shot.continuity_mode == "frame_chain" and shot.previous_shot_id:
            raise ApplicationError(
                422, "Shot nối khung lấy khung đầu từ shot trước; sửa khung cuối của shot trước.",
                category="first_frame_from_upstream", retryable=False,
            )
        if not shot.first_frame_asset_id:
            raise ApplicationError(
                422, "Shot chưa có khung đầu để sửa; tạo khung đầu trước.",
                category="first_frame_missing", retryable=False,
            )
        refs = [shot.first_frame_asset_id]
        if region is not None:
            refs.append((await self._marked_frame(project_id, shot, region)).id)
        text = first_frame_edit_prompt(instruction, marked=region is not None)
        await self._validate_references(project_id, refs)
        return await self._stage(project, connection, model_id, TARGET_SHOT_FIRST_FRAME, shot.id, text, refs)

    async def _marked_frame(self, project_id: str, shot: Any, region: Region) -> Asset:
        """A copy of the shot's first frame with the region boxed in red, stored as a reference asset
        of the shot (added to the session; committed with the job)."""
        source = await self.repository.get_asset(shot.first_frame_asset_id)
        if source is None or source.project_id != project_id:
            raise ApplicationError(404, "Không tìm thấy ảnh khung đầu của shot.")
        storage = LocalAssetStorage(settings.media_root)
        try:
            content = await asyncio.to_thread(storage.resolve_safe_path(source.storage_rel_path).read_bytes)
            marked = await asyncio.to_thread(mark_region, content, region)
            saved = await asyncio.to_thread(
                storage.save_bytes, project_id, f"edit-region-{shot.id}.png", marked, "image/png"
            )
        except (OSError, ValueError, AssetStorageError) as exc:
            raise ApplicationError(
                422, f"Không vẽ được vùng cần sửa lên khung đầu: {exc}",
                category="first_frame_edit_region", retryable=False,
            ) from exc
        asset = Asset(
            id=f"ast_{uuid.uuid4().hex[:10]}",
            project_id=project_id,
            scene_id=shot.scene_id,
            shot_id=shot.id,
            asset_type="reference",
            filename=saved.safe_filename,
            storage_rel_path=saved.storage_rel_path,
            mime_type=saved.detected_mime,
            size_bytes=saved.size_bytes,
            sha256=saved.sha256,
        )
        self.repository.session.add(asset)
        await self.repository.session.flush()
        return asset

    async def create_first_frame_batch(
        self,
        project_id: str,
        *,
        connection_id: str,
        model_id: str | None,
        shot_ids: list[str] | None,
        only_missing: bool,
        skip_logic_review: bool = False,
    ) -> tuple[list[ReferenceImageJob], list[dict[str, str]]]:
        """Stage one first-frame job per eligible shot, in shot order; return (jobs, skipped).

        Refused (422) while the script's logic review is missing, out of date or has a blocker,
        unless ``skip_logic_review`` (ScriptLogicService.gate).

        Skipped: chained shots (their first frame comes from the previous shot), shots that
        already have a first frame when ``only_missing``, shots with a job still running, and
        shots whose shot state has a blocker (``first_frame_blockers``) and shots whose own images exceed
        the still-image budget (spec 6.4).
        The worker renders the batch one image at a time (see ``run_batch``).
        """
        project = await self._project(project_id)
        connection = await self._connection(connection_id)
        if not skip_logic_review:
            from muse_orchestrator.application.script_logic_service import ScriptLogicService

            refused = await ScriptLogicService(self.repository).gate(project_id)
            if refused is not None:
                raise ApplicationError(422, refused[1], category=refused[0], retryable=False)
        shots = sorted(await self.repository.list_project_shots(project_id) or [], key=lambda s: s.sequence_index)
        if shot_ids is not None:
            wanted = set(shot_ids)
            if not wanted <= {s.id for s in shots}:
                raise ApplicationError(422, "Mọi shot_ids phải thuộc project đang thao tác.")
            shots = [s for s in shots if s.id in wanted]
        existing = await self.repository.list_reference_image_jobs(
            project_id, target_kind=TARGET_SHOT_FIRST_FRAME, limit=1000
        )
        stale = stale_job_ids(existing)
        busy = {job.target_id for job in existing if job.state in ("queued", "running") and job.id not in stale}
        entries, style = await self._bible(project_id)
        eligible: list[ShotRecord] = []
        skipped: list[dict[str, str]] = []
        for shot in shots:
            if shot.continuity_mode == "frame_chain" and shot.previous_shot_id:
                skipped.append({"shot_id": shot.id, "reason": "chained"})
            elif only_missing and shot.first_frame_asset_id:
                skipped.append({"shot_id": shot.id, "reason": "has_first_frame"})
            elif shot.id in busy:
                skipped.append({"shot_id": shot.id, "reason": "job_running"})
            elif first_frame_blockers(shot):
                skipped.append({"shot_id": shot.id, "reason": "shot_state_blocker"})
            elif any(isinstance(i, dict) and i.get("code") == "OPERATOR_REFERENCES_EXCEED_BUDGET"
                     and i.get("field") == STILL_FIELD for i in shot.lint_report_json or []):
                skipped.append({"shot_id": shot.id, "reason": "operator_references_exceed_budget"})
            else:
                eligible.append(shot)
        if len(eligible) > MAX_BATCH_JOBS:
            raise ApplicationError(
                422, f"Tối đa {MAX_BATCH_JOBS} ảnh khung đầu trong một lượt; chọn bớt shot.",
                category="batch_too_large", retryable=False,
            )
        batch_id = f"rib_{uuid.uuid4().hex[:10]}"
        staged = []
        for shot in eligible:
            try:
                staged.append(await self._stage_first_frame(
                    project, connection, model_id, shot, entries, style, None, commit=False, batch_id=batch_id
                ))
            except ApplicationError as exc:
                # A shot whose stored lint predates the budget check: skipped, not the whole batch.
                if exc.category not in ("operator_references_exceed_budget", "prompt_too_long"):
                    raise
                skipped.append({"shot_id": shot.id, "reason": exc.category})
        await self.repository.commit_pipeline_changes()
        return staged, skipped

    async def _bible(self, project_id: str) -> tuple[dict[str, StoryBibleEntry], StoryBibleEntry | None]:
        entries = {e.code_name: e for e in await self.repository.list_story_bible_entries(project_id)}
        return entries, next((e for e in entries.values() if e.entry_type == "style"), None)

    async def _stage_first_frame(
        self, project: Any, connection: Any, model_id: str | None, shot: Any,
        entries: dict[str, StoryBibleEntry], style: StoryBibleEntry | None, prompt: str | None,
        *, commit: bool = True, batch_id: str | None = None, fix_note: str | None = None,
    ) -> ReferenceImageJob:
        continuity_state, direction = await scene_carried(self.repository, shot, at_opening=True)
        previous_end, master_frame = await scene_neighbours(self.repository, shot)
        characters = [(c, e.display_name) for c, e in entries.items() if e.entry_type == "character"]
        cast = [(c, n) for c, n in characters if c in (shot.subject_codes or [])]
        context, profiles, names = await load_shot_context(
            self.repository, shot, entries, for_cast(direction, cast, characters)
        )
        found = shot_set_camera(shot, entries)
        set_camera = camera_sentence(*found) if found is not None else None
        text = (prompt or "").strip() or shot_first_frame_prompt(
            shot, entries, style, continuity_state, context.direction, previous_end,
            views=context.views, prop_states=prop_lines(context.opening_props),
            dna_blocks=dna_blocks(context, profiles, names, budget_for(settings.prompt_budgets), kind="first_frame"),
            set_camera=set_camera,
        )
        # Style, the operator's images, then the slots of the shot's intent (spec 6.4).
        selection = still_selection(context, shot, entries, style_reference_id(style), master_frame)
        if selection.error:
            raise ApplicationError(
                422,
                f"OPERATOR_REFERENCES_EXCEED_BUDGET: {len(shot.reference_asset_ids or [])} ảnh tham chiếu của shot"
                + (" cùng ảnh style" if style_reference_id(style) else "")
                + f" vượt giới hạn {MAX_REFERENCE_IMAGES} ảnh của khung đầu; bỏ bớt ảnh.",
                category="operator_references_exceed_budget",
                retryable=False,
            )
        refs = selection.asset_ids
        if fix_note:
            # A redraw after a failed check (services/frame_redraw.py): the check's own findings.
            text = f"{text}\n{fix_note}"
        text = with_style_note(text, refs, style)
        notes = reference_role_notes(selection.slots, entries, context.effective.reference_tags)
        if notes:
            text = f"{text}\n{notes}"
        await self._validate_references(project.id, refs)
        job = await self._stage(
            project, connection, model_id, TARGET_SHOT_FIRST_FRAME, shot.id, text, refs,
            commit=False, batch_id=batch_id,
        )
        job.reference_selection = selection.record()
        if commit:
            await self.repository.commit_pipeline_changes()
        return job

    async def list_jobs(
        self, project_id: str, *, target_kind: str | None, limit: int, target_id: str | None = None
    ) -> list[ReferenceImageJob]:
        await self._project(project_id)
        return await self.repository.list_reference_image_jobs(
            project_id, target_kind=target_kind, limit=limit, target_id=target_id
        )

    async def stale_ids_for(self, project_id: str, target_kind: str) -> set[str]:
        """Stale jobs of a project's queue (see ``stale_job_ids``)."""
        return stale_job_ids(
            await self.repository.list_reference_image_jobs(project_id, target_kind=target_kind, limit=1000)
        )

    async def get_job(self, project_id: str, job_id: str) -> ReferenceImageJob:
        job = await self.repository.session.get(ReferenceImageJob, job_id)
        if job is None or job.project_id != project_id:
            raise ApplicationError(404, "Không tìm thấy lượt tạo ảnh tham chiếu.")
        return job

    # --- operator answer ------------------------------------------------------------------

    async def _waiting_job(self, project_id: str, job_id: str) -> tuple[ReferenceImageJob, Any]:
        job = await self.get_job(project_id, job_id)
        if job.state != "awaiting_input" or not job.external_task_id:
            raise ApplicationError(
                409,
                "Lượt tạo ảnh này không còn chờ câu trả lời.",
                category=ErrorCategory.INPUT_NOT_PENDING.value,
                retryable=False,
            )
        connection = await self.repository.get_connection(job.connection_id)
        if connection is None:
            raise ApplicationError(404, "Connection không tồn tại.")
        return job, self.provider_factory(connection)

    async def reply_job(
        self, project_id: str, job_id: str, *, text: str | None = None, choice: str | None = None
    ) -> ReferenceImageJob:
        """Answer the image model's question in the same conversation (the worker keeps polling).

        409 when the job is not waiting (or the provider no longer is); 422 for a ``choice`` the
        question did not offer.
        """
        job, provider = await self._waiting_job(project_id, job_id)
        options = (job.question_json or {}).get("options") or []
        if choice is not None and choice not in options:
            raise ApplicationError(422, "Lựa chọn không có trong câu hỏi.", category="invalid_choice", retryable=False)
        await provider.reply(job.external_task_id, {"text": text} if text is not None else {"choice": choice})
        job.state = "running"
        job.question_json = None
        job.updated_at = datetime.now(timezone.utc)
        await self.repository.session.commit()
        return job

    async def cancel_waiting_job(self, project_id: str, job_id: str) -> ReferenceImageJob:
        """Skip a job waiting on a question: cancel the provider task; the worker then fails it
        and moves on to the batch's next image."""
        job, provider = await self._waiting_job(project_id, job_id)
        await provider.cancel(job.external_task_id)
        return job

    async def _project(self, project_id: str) -> Any:
        project = await self.repository.get_project(project_id)
        if project is None:
            raise ApplicationError(404, "Project không tồn tại.")
        return project

    async def _connection(self, connection_id: str) -> Any:
        connection = await self.repository.get_connection(connection_id)
        if connection is None:
            raise ApplicationError(404, "Connection không tồn tại.")
        if connection.provider_type != "muse2api":
            raise ApplicationError(
                422,
                "Tạo ảnh tham chiếu cần một connection muse2api (model ảnh).",
                category="reference_connection_unsupported",
                retryable=False,
            )
        if not connection.enabled:
            raise ApplicationError(422, "Connection đang bị tắt.", category="connection_disabled", retryable=False)
        return connection

    async def _style(self, project_id: str) -> StoryBibleEntry | None:
        entries = await self.repository.list_story_bible_entries(project_id)
        return next((e for e in entries if e.entry_type == "style"), None)

    async def _validate_references(self, project_id: str, asset_ids: list[str]) -> None:
        if len(asset_ids) > MAX_REFERENCE_IMAGES:
            raise ApplicationError(
                422, f"Tối đa {MAX_REFERENCE_IMAGES} ảnh tham chiếu cho một lượt tạo ảnh.",
                category="too_many_reference_images", retryable=False,
            )
        if asset_ids and not set(asset_ids) <= set(await self.repository.list_project_asset_ids(project_id)):
            raise ApplicationError(422, "Mọi ảnh tham chiếu phải thuộc project đang thao tác.")

    async def _stage(
        self, project: Any, connection: Any, model_id: str | None, kind: str, target_id: str,
        prompt: str, refs: list[str], *, commit: bool = True, batch_id: str | None = None,
    ) -> ReferenceImageJob:
        if len(prompt) > MAX_PROMPT_CHARS:
            raise ApplicationError(422, f"Prompt ảnh tối đa {MAX_PROMPT_CHARS} ký tự.",
                                   category="prompt_too_long", retryable=False)
        job = ReferenceImageJob(
            id=f"rij_{uuid.uuid4().hex[:10]}",
            project_id=project.id,
            target_kind=kind,
            target_id=target_id,
            batch_id=batch_id,
            connection_id=connection.id,
            model_id=(model_id or DEFAULT_IMAGE_MODEL).strip()[:128],
            aspect_ratio=project.aspect_ratio,
            prompt=prompt,
            reference_asset_ids=refs,
            state="queued",
        )
        self.repository.stage_pipeline_entity(job)
        if commit:
            await self.repository.commit_pipeline_changes()
        return job

    # --- run (worker) -------------------------------------------------------------------

    async def run_job(self, job_id: str) -> str:
        """Worker entry point: run one queued job to succeeded/failed; return the final state."""
        session = self.repository.session
        job = await session.get(ReferenceImageJob, job_id)
        if job is None:
            return "missing"
        if job.state != "queued":
            return job.state
        connection = await self.repository.get_connection(job.connection_id)
        if connection is None or not connection.enabled:
            return await self._fail(job, "Connection không còn dùng được.")
        job.state = "running"
        await session.commit()

        provider = self.provider_factory(connection)
        secrets = [vault.decrypt(connection.encrypted_api_key) or ""]
        try:
            request = ImageGenerationRequest(
                shot_id=job.target_id,
                prompt=job.prompt,
                model_id=job.model_id,
                aspect_ratio=job.aspect_ratio,
                reference_image_urls=await self._reference_uris(job),
                idempotency_key=job.id,
            )
            result_ref = await self._generate(job, provider, request, secrets)
            asset = await self._store(job, provider, connection, result_ref)
            try:
                await self._attach(job, asset)
            except BaseException:
                # The rollback in _fail drops the asset row; do not leave its file behind.
                _unlink_quietly(os.path.join(settings.media_root, asset.storage_rel_path))
                raise
        except _JobFailed as exc:
            return await self._fail(
                job, SecretRedactor.redact_text(exc.message, secrets), _redacted_question(exc.question, secrets)
            )
        except ProviderFailure as exc:
            return await self._fail(job, SecretRedactor.redact_text(f"[{exc.category.value}] {exc.message}", secrets))
        except Exception as exc:  # noqa: BLE001 - recorded on the job, never leaves it running
            logger.exception("Reference image job %s failed", job.id)
            return await self._fail(job, f"Unexpected reference image error ({type(exc).__name__}).")
        job.result_asset_id = asset.id
        job.question_json = None
        job.state = "succeeded"
        job.finished_at = datetime.now(timezone.utc)
        await session.commit()
        if job.sheet:
            await self._check_sheet(job, asset.id, connection)
        return job.state

    async def _check_sheet(self, job: ReferenceImageJob, asset_id: str, connection: Any) -> None:
        """The sheet check (spec 9.5) in two stages: a blind description of the new image (and of the
        canonical image, once), then a text-only comparison with the approved values and the canonical
        description. Advisory (D21): it records unconfirmed disagreements and never rejects the sheet;
        a failure is recorded on the reference, the image stays."""
        session = self.repository.session
        provider = self.chat_provider_factory(connection)
        entry = await session.get(StoryBibleEntry, job.target_id)
        profile = stored_profile(entry.mutable_attributes if entry is not None else None)
        if entry is None or profile is None:
            return
        now = datetime.now(timezone.utc).isoformat()
        description: dict[str, str] | None = None
        try:
            description = await self._describe(provider, job.project_id, asset_id)
            canonical = next((r for r in profile.references if r.kind == "canonical" and r.status == "approved"), None)
            canonical_text = None
            if job.sheet.get("kind") != "canonical" and canonical is not None:
                canonical_text = canonical.description or await self._describe(provider, job.project_id, canonical.asset_id)
                if canonical.description is None:
                    profile = record_check(profile, canonical.asset_id, description=canonical_text, disagreements=[],
                                           model_id=SHEET_CHECK_MODEL, now=now)
            pairs = comparison_pairs(profile, description, job.sheet.get("outfit_id"), canonical_text)
            disagreements: list[dict[str, str]] = []
            if pairs:
                reply = await self._chat_text(provider, [{"role": "user", "content": compare_prompt(pairs)}])
                disagreements = parse_comparison(reply, pairs)
            profile = record_check(profile, asset_id, description=description, disagreements=disagreements,
                                   model_id=SHEET_CHECK_MODEL, now=now)
        except (ProviderFailure, ValueError, DnaEditError) as exc:
            message = exc.message if isinstance(exc, ProviderFailure) else str(exc)
            try:
                profile = record_check(profile, asset_id, description=description, disagreements=[],
                                       model_id=SHEET_CHECK_MODEL, now=now, error=f"check failed: {message}")
            except DnaEditError:
                return
        entry.mutable_attributes = {**entry.mutable_attributes, "dna": profile.model_dump(mode="json")}
        await session.commit()

    async def _describe(self, provider: Any, project_id: str, asset_id: str) -> dict[str, str]:
        uri = await GenerationQueueService.load_first_frame_data_uri(
            self.repository.session, SimpleNamespace(project_id=project_id), asset_id=asset_id
        )
        if uri is None:
            raise ValueError(f"image {asset_id} cannot be loaded")
        content = [{"type": "text", "text": describe_prompt()}, {"type": "image_url", "image_url": {"url": uri}}]
        return parse_description(await self._chat_text(provider, [{"role": "user", "content": content}]))

    async def _chat_text(self, provider: Any, messages: list[dict[str, Any]]) -> str:
        for delay in (*BUSY_RETRY_DELAYS_SECONDS, None):
            try:
                return await provider.chat_completion(messages, SHEET_CHECK_MODEL, timeout=SHEET_CHECK_TIMEOUT_SECONDS)
            except ProviderFailure as exc:
                if not exc.retryable or delay is None:
                    raise
                await self.sleep(delay)
        raise AssertionError("unreachable")  # pragma: no cover

    async def run_batch(self, job_ids: list[str]) -> dict[str, str]:
        """Worker entry point for a batch: run the jobs one after another (one gateway account)."""
        return {job_id: await self.run_job(job_id) for job_id in job_ids}

    async def _reference_uris(self, job: ReferenceImageJob) -> list[str]:
        owner = SimpleNamespace(project_id=job.project_id)
        uris: list[str] = []
        total = 0
        for asset_id in job.reference_asset_ids or []:
            try:
                uri = await GenerationQueueService.load_first_frame_data_uri(
                    self.repository.session, owner, asset_id=asset_id
                )
            except ProviderFailure as exc:
                raise _JobFailed(
                    f"Reference image {asset_id} cannot be sent: " + exc.message.replace("First-frame asset", "the asset")
                ) from exc
            if uri is None:
                continue
            total += (len(uri) * 3) // 4
            if total > _REFERENCE_TOTAL_MAX_BYTES:
                raise _JobFailed("Reference images exceed the 20 MiB provider handoff limit in total.")
            uris.append(uri)
        return uris

    async def _touch(self, job: ReferenceImageJob) -> None:
        job.updated_at = datetime.now(timezone.utc)
        await self.repository.session.commit()

    async def _dispatch(self, job: ReferenceImageJob, provider: Any, request: ImageGenerationRequest) -> str:
        for attempt, delay in enumerate((*BUSY_RETRY_DELAYS_SECONDS, None)):
            try:
                task = await provider.generate_image(request)
            except ProviderFailure as exc:
                # Only failures before the request was sent are retryable; an unknown outcome
                # (dispatch_outcome_unknown) is never re-sent, to avoid a second paid image.
                if not exc.retryable or delay is None:
                    raise
                logger.info("Image provider busy for %s (attempt %d); retrying", job.id, attempt + 1)
                await self._touch(job)
                await self.sleep(delay)
                continue
            job.external_task_id = task.external_task_id
            await self._touch(job)
            return task.external_task_id
        raise AssertionError("unreachable")  # pragma: no cover

    async def _generate(
        self, job: ReferenceImageJob, provider: Any, request: ImageGenerationRequest, secrets: list[str]
    ) -> str:
        """Dispatch and poll until the provider has an image; return its result reference."""
        questions = 0
        for dispatch in range(1, MAX_DISPATCHES + 1):
            task_id = await self._dispatch(job, provider, request)
            waited = 0.0
            input_waited = 0.0
            while True:
                await self.sleep(POLL_INTERVAL_SECONDS)
                try:
                    status = await provider.get_task(task_id)
                except ProviderFailure as exc:
                    waited += POLL_INTERVAL_SECONDS
                    if exc.retryable and waited < POLL_TIMEOUT_SECONDS:
                        await self._touch(job)
                        continue
                    raise
                if status.status == "needs_input" and (
                    questions >= QUESTION_RETRIES or dispatch >= MAX_DISPATCHES
                ):
                    # Keep the conversation open: the operator's answer goes to this same task
                    # (reply_job), so muse.ai keeps the context of its own question. A new
                    # conversation would only ask again.
                    input_waited += POLL_INTERVAL_SECONDS
                    if input_waited > INPUT_WAIT_SECONDS:
                        await self._cancel_quietly(provider, task_id)
                        raise _JobFailed(
                            f"No answer within {INPUT_WAIT_SECONDS // 60} min; the task was cancelled.",
                            question=status.question,
                        )
                    await self._mirror(job, "awaiting_input", _redacted_question(status.question, secrets))
                    continue
                waited += POLL_INTERVAL_SECONDS
                if status.status in ("queued", "running") and job.state != "running":
                    await self._mirror(job, "running", None)
                if status.status == "succeeded":
                    return status.result_media_url or task_id
                if status.status == "failed":
                    if status.error_code == CANCELLED_ERROR_CODE and job.question_json is not None:
                        raise _JobFailed("Skipped by the operator; the task was cancelled.", question=job.question_json)
                    if status.error_code == NO_ACCOUNT_ERROR_CODE and dispatch < MAX_DISPATCHES:
                        # Nothing was generated upstream; send the request again.
                        await self._touch(job)
                        break
                    raise _JobFailed(f"Provider failed the image: {status.error_message or status.error_code or 'no reason given'}")
                if status.status == "needs_input":
                    # The muse.ai agent sometimes declines a frame and offers alternatives instead
                    # of rendering; nothing was generated. A fresh conversation usually renders it,
                    # so the first question is dropped and the request sent once more. A later
                    # question waits for the operator (above). Never answer it for the operator.
                    await self._cancel_quietly(provider, task_id)
                    questions += 1
                    logger.info("Image job %s got a question instead of an image; retrying once", job.id)
                    # Kept on the still-running job so Studio can say muse.ai asked and the
                    # request went out again, instead of the question vanishing.
                    await self._mirror(job, "running", _redacted_question(status.question, secrets))
                    break
                if waited >= POLL_TIMEOUT_SECONDS:
                    await self._cancel_quietly(provider, task_id)
                    raise _JobFailed(f"No image after {int(POLL_TIMEOUT_SECONDS)} s; the task was cancelled.")
                await self._touch(job)
        raise _JobFailed("The gateway had no free account after several attempts.")

    async def _mirror(self, job: ReferenceImageJob, state: str, question: dict[str, Any] | None) -> None:
        """Mirror the provider: ``awaiting_input`` with its question, or ``running`` again.

        The row is re-read first, because ``reply_job`` (an API request) also moves a job back
        to ``running``; a follow-up question must still be shown.
        """
        await self.repository.session.refresh(job)
        if job.state != state or job.question_json != question:
            job.state = state
            job.question_json = question
        await self._touch(job)

    @staticmethod
    async def _cancel_quietly(provider: Any, task_id: str) -> None:
        try:
            await provider.cancel(task_id)
        except Exception:  # noqa: BLE001 - best effort; the job fails either way
            logger.info("Could not cancel image task %s", task_id)

    async def _store(self, job: ReferenceImageJob, provider: Any, connection: Any, result_ref: str) -> Asset:
        dest_dir = os.path.join(settings.media_root, job.project_id, "generated")
        stored = None
        try:
            stored = await provider.download_result(result_ref, dest_dir)
            await verify_downloaded_artifact(stored.local_path, "image", connection.provider_type, stored.mime_type)
            if job.target_kind in (TARGET_SHOT_FIRST_FRAME, TARGET_SET_VIEW):
                # A view is the set of a first frame: in the film's shape, or the frame follows its shape.
                stored = await self._crop_to_aspect(stored, job.aspect_ratio)
            stored = await asyncio.to_thread(_with_sniffed_image_mime, stored)
            # muse.ai sometimes attaches an earlier file from its workspace instead of a new render
            # (2026-10-30: the "head turned right" frame came back as the "turned left" one after its
            # own render failed). The same bytes are never a new image.
            duplicate = await self.repository.find_project_asset_by_sha256(job.project_id, stored.sha256)
            if duplicate is not None:
                raise ProviderFailure(
                    ErrorCategory.DUPLICATE_RESULT,
                    f"muse.ai returned an image already stored as {duplicate.id}; no new image was generated.",
                    retryable=False,
                )
            rel_path = media_rel_path(stored.local_path, settings.media_root)
        except (ProviderFailure, AssetStorageError):
            if stored is not None:
                _unlink_quietly(stored.local_path)
            raise
        shot = None
        if job.target_kind == TARGET_SHOT_FIRST_FRAME:
            shot = await self.repository.session.get(ShotRecord, job.target_id)
        asset = Asset(
            id=f"ast_{uuid.uuid4().hex[:10]}",
            project_id=job.project_id,
            scene_id=shot.scene_id if shot is not None else None,
            shot_id=shot.id if shot is not None else None,
            asset_type="reference",
            filename=os.path.basename(stored.local_path),
            storage_rel_path=rel_path,
            mime_type=stored.mime_type,
            size_bytes=stored.size_bytes,
            sha256=stored.sha256,
            provider_id=connection.id,
            model_id=job.model_id,
            is_locked_reference=job.target_kind in (TARGET_BIBLE_ENTRY, TARGET_SET_PLAN, TARGET_SET_VIEW),
        )
        self.repository.session.add(asset)
        return asset

    @staticmethod
    async def _crop_to_aspect(stored: StoredMedia, aspect_ratio: str) -> StoredMedia:
        """A first frame in the project's aspect ratio; the video model follows the frame's shape."""
        try:
            cropped = await asyncio.to_thread(crop_to_aspect, stored.local_path, aspect_ratio)
        except (OSError, ValueError) as exc:
            raise AssetStorageError(f"The first frame could not be cropped to {aspect_ratio}.") from exc
        if cropped is None:
            return stored
        _unlink_quietly(stored.local_path)
        logger.info("First frame cropped to %s (%dx%d).", aspect_ratio, cropped.width, cropped.height)
        return StoredMedia(cropped.local_path, cropped.mime_type, cropped.size_bytes, cropped.sha256)

    async def _attach(self, job: ReferenceImageJob, asset: Asset) -> None:
        session = self.repository.session
        if job.target_kind == TARGET_BIBLE_ENTRY:
            entry = await session.get(StoryBibleEntry, job.target_id)
            if entry is None:
                raise _JobFailed("The Story Bible entry was deleted while the image was rendering.")
            if job.sheet:
                # A typed sheet: a candidate of its kind for the operator (spec 6.2).
                spec = job.sheet
                profile = add_candidate(
                    stored_profile(entry.mutable_attributes), asset.id, str(spec.get("kind")),
                    now=datetime.now(timezone.utc).isoformat(), outfit_id=spec.get("outfit_id"),
                    prop_id=spec.get("prop_id"), panels=spec.get("panels"),
                )
                entry.mutable_attributes = {**entry.mutable_attributes, "dna": profile.model_dump(mode="json")}
                return
            if migrating(entry.mutable_attributes):
                # A version-2 entry with typed references: the image waits for the operator to classify
                # it; the id list is derived and has a single writer (spec 6.7).
                profile = add_candidate(stored_profile(entry.mutable_attributes), asset.id, "legacy",
                                        now=datetime.now(timezone.utc).isoformat())
                entry.mutable_attributes = {**entry.mutable_attributes, "dna": profile.model_dump(mode="json")}
                return
            entry.reference_asset_ids = [*(entry.reference_asset_ids or []), asset.id]
            return
        if job.target_kind in (TARGET_SET_PLAN, TARGET_SET_VIEW):
            await self._attach_set_image(job, asset)
            return
        shot = await session.get(ShotRecord, job.target_id)
        if shot is None:
            raise _JobFailed("The shot was deleted while the image was rendering.")
        if shot.continuity_mode == "frame_chain" and shot.previous_shot_id:
            raise _JobFailed("The shot now takes its first frame from the previous shot; the image was not applied.")
        shot.first_frame_asset_id = asset.id

    async def _attach_set_image(self, job: ReferenceImageJob, asset: Asset) -> None:
        """A floor plan replaces the location's plan and unapproves every view drawn from the old one;
        a view replaces its camera's view, unapproved. The entry is read locked, as every writer of
        the set does (application/set_design_service.py)."""
        entries = await self.repository.list_story_bible_entries(job.project_id)
        for listed in entries:
            design = stored_set(listed.mutable_attributes) if listed.entry_type == "location" else None
            if design is None:
                continue
            if job.target_kind == TARGET_SET_PLAN and listed.id != job.target_id:
                continue
            if job.target_kind == TARGET_SET_VIEW and find_camera(design, job.target_id) is None:
                continue
            entry = await self.repository.lock_story_bible_entry(job.project_id, entry_id=listed.id)
            design = stored_set(entry.mutable_attributes) if entry is not None else None
            if entry is None or design is None:
                break
            if job.target_kind == TARGET_SET_PLAN:
                design.floor_plan_asset_id = asset.id
                for camera in design.cameras:
                    camera.view_approved = False
            else:
                camera = find_camera(design, job.target_id)
                if camera is None:
                    break
                if _CAMERA_WORDS.search(job.prompt) and camera_sentence(design, camera) not in job.prompt:
                    raise _JobFailed(
                        f"Camera {camera.label} or the layout changed while the view was rendering; the image was not attached. Render the view again."
                    )
                camera.view_asset_id = asset.id
                camera.view_approved = False
            entry.mutable_attributes = with_set(entry.mutable_attributes, design)
            return
        raise _JobFailed("The location or its camera was deleted while the image was rendering.")

    async def _fail(
        self, job: ReferenceImageJob, message: str, question: dict[str, Any] | None = None
    ) -> str:
        # Drop a half-attached asset/target change; the job row itself was committed earlier.
        job_id = job.id
        await self.repository.session.rollback()
        job = await self.repository.session.get(ReferenceImageJob, job_id) or job
        job.state = "failed"
        job.error_message_redacted = message[:2000]
        job.question_json = question
        job.finished_at = datetime.now(timezone.utc)
        await self.repository.session.commit()
        return job.state


def _unlink_quietly(path: str | None) -> None:
    if path:
        try:
            os.unlink(path)
        except OSError:
            pass
