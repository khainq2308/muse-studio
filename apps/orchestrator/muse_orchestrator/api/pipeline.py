from __future__ import annotations
import csv
import io
import json
from typing import Annotated, Any, Literal
from typing_extensions import TypeAliasType
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from muse_orchestrator.api.arq_dispatch import schedule_normalization_job
from muse_orchestrator.api.dependencies import (
    get_pipeline_service,
    get_script_normalization_service,
    get_studio_repository,
)
from muse_orchestrator.application.pipeline_service import PipelineService
from muse_orchestrator.application.script_normalization_service import (
    ScriptNormalizationService,
)
from muse_orchestrator.application.script_normalization_service import is_stale as is_normalization_stale
from muse_orchestrator.services.frame_qc import QC_VERSION
from muse_orchestrator.services.prop_states import Timeline
from muse_orchestrator.services.shot_state import (
    CameraView,
    PovSource,
    PropState,
    SceneEntryState,
    ShotState,
    stored_entry_state,
    stored_shot_state,
)
from muse_orchestrator.services.script_v2 import V2_EXAMPLE
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.core.security import verify_single_admin
from muse_orchestrator.models.domain import (
    SceneRecord,
    ShotRecord,
    ShotApprovalState,
    ShotGenerationState,
)
from muse_orchestrator.services.script_parser import (
    MAX_SCRIPT_CHARS,
    MAX_SCRIPT_LINE_CHARS,
    MAX_SHOT_DURATION_SECONDS,
    ScriptSourceFormat,
)

router = APIRouter(
    prefix="/api/v1/projects/{project_id}", tags=["M2 Script-to-Shot Pipeline"]
)


JsonValue = TypeAliasType(
    "JsonValue",
    str | int | float | bool | None | list["JsonValue"] | dict[str, "JsonValue"],
)

MAX_REFERENCE_ASSETS = 32
# A character's DNA v2 profile (spec 3) keeps its references, provenance and change history here, so
# a fully specified character outgrows 32 768 characters (Conan v3, 2026-10-31).
MAX_MUTABLE_ATTRIBUTES_CHARS = 131_072


def _check_asset_ids(value: list[str] | None) -> list[str] | None:
    if value is not None and any(not item or len(item) > 64 for item in value):
        raise ValueError("asset ids must be 1-64 characters")
    return value


class ScriptImportIn(BaseModel):
    raw_content: str = Field(..., min_length=5, max_length=MAX_SCRIPT_CHARS)
    # The analyzer has one grammar (MuseFlow, Markdown markers accepted); see SCRIPT_SOURCE_FORMATS.
    source_format: ScriptSourceFormat = Field(
        default=ScriptSourceFormat.MUSEFLOW,
        description=(
            "Grammar of raw_content. Only MuseFlow is parsed (Markdown heading/bold markers are "
            "accepted inside it); other values are rejected with 422."
        ),
    )
    auto_apply_proposal: bool = Field(default=False)
    # Required to re-apply a script over shots that already have generated takes.
    replace_existing: bool = Field(default=False)
    keep_story_bible: bool = Field(
        default=False,
        description=(
            "Keep the project's Story Bible (the next episode of a series): a MuseFlow v2 script "
            "may use the existing character, set and prop codes and style without defining them, "
            "and applying it replaces only scenes and shots."
        ),
    )


class StyleMutableAttributesIn(BaseModel):
    """Typed contract for the style entry attributes consumed by the prompt compiler."""

    model_config = ConfigDict(extra="allow")

    color_palette: str | None = Field(default=None, max_length=255)
    negative_constraints: list[str] | None = Field(default=None, max_length=64)
    forbidden_terms: list[str] | None = Field(default=None, max_length=64)

    @field_validator("negative_constraints", "forbidden_terms")
    @classmethod
    def _bounded_terms(cls, value: list[str] | None) -> list[str] | None:
        if value is not None and any(len(item) > 255 for item in value):
            raise ValueError("each term must be at most 255 characters")
        return value


class BibleEntryCreateIn(BaseModel):
    entry_type: str = Field(..., pattern=r"^(character|location|style|prop)$")
    code_name: str = Field(..., min_length=2, max_length=128)
    display_name: str = Field(..., min_length=1, max_length=255)
    immutable_traits: str = Field(default="", max_length=8_000)
    mutable_attributes: dict[str, JsonValue] = Field(default_factory=dict)
    reference_asset_ids: list[str] = Field(
        default_factory=list, max_length=MAX_REFERENCE_ASSETS
    )
    requires_reference_lock: bool = Field(default=False)

    @field_validator("reference_asset_ids")
    @classmethod
    def _bounded_ids(cls, value: list[str]) -> list[str]:
        return _check_asset_ids(value) or []

    @model_validator(mode="after")
    def _validate_mutable_attributes(self) -> "BibleEntryCreateIn":
        if (
            len(json.dumps(self.mutable_attributes, ensure_ascii=False))
            > MAX_MUTABLE_ATTRIBUTES_CHARS
        ):
            raise ValueError(
                f"mutable_attributes exceeds {MAX_MUTABLE_ATTRIBUTES_CHARS} characters"
            )
        if self.entry_type == "style":
            # A wrongly typed style entry would otherwise be committed and break every
            # later recompile; reject it with 422 instead.
            StyleMutableAttributesIn.model_validate(self.mutable_attributes)
        return self


class DialogueLineIn(BaseModel):
    """One spoken line of a shot: a Story Bible character code or ``NARRATOR``."""

    model_config = ConfigDict(extra="forbid")

    speaker: str = Field(..., min_length=1, max_length=128)
    at: float = Field(default=0.0, ge=0, le=MAX_SHOT_DURATION_SECONDS, allow_inf_nan=False)
    text: str = Field(..., min_length=1, max_length=1000)
    delivery: str = Field(default="", max_length=200)
    # Voice-over (narrator, a character off frame) rather than lip-synced on screen.
    off_screen: bool | None = None

    @field_validator("speaker", "text")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("must not be blank")
        return value.strip()

    @model_validator(mode="after")
    def _narrator_is_off_screen(self) -> "DialogueLineIn":
        if self.off_screen is None:
            self.off_screen = self.speaker == "NARRATOR"
        return self


class ShotUpdateIn(BaseModel):
    # Unknown fields fail with 422: silently ignoring them returned 200 without saving
    # anything (action_start/action_end were dropped this way before they were added).
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    # String lengths match the shots table columns (String(64) / Text).
    shot_size: str | None = Field(default=None, min_length=1, max_length=64)
    # The MuseFlow v2 angle vocabulary (services/script_v2.py CAMERA_ANGLES).
    camera_angle: Literal["eye_level", "low", "high", "overhead", "dutch", "pov"] | None = None
    camera_motion: str | None = Field(default=None, min_length=1, max_length=64)
    composition: str | None = Field(default=None, min_length=1, max_length=2000)
    action: str | None = Field(default=None, min_length=1, max_length=4000)
    # ADR-010 action boundaries. Empty clears a boundary; empty and generic placeholders
    # are left out of the compiled prompt and hash by the prompt compiler. The bound is
    # the longest value the script parser can store (one script line).
    action_start: str | None = Field(default=None, max_length=MAX_SCRIPT_LINE_CHARS)
    action_end: str | None = Field(default=None, max_length=MAX_SCRIPT_LINE_CHARS)
    # Characters visible in the shot (Story Bible codes); unknown codes are lint blockers.
    subject_codes: list[Annotated[str, Field(min_length=1, max_length=128)]] | None = Field(
        default=None, max_length=32
    )
    shot_negative_prompt: str | None = Field(default=None, max_length=MAX_SCRIPT_LINE_CHARS)
    audio_notes: str | None = Field(default=None, max_length=MAX_SCRIPT_LINE_CHARS)
    # Emotion/expression and lighting of this shot (MuseFlow v2 "Cảm xúc" / "Ánh sáng"); "" clears.
    emotion: str | None = Field(default=None, max_length=MAX_SCRIPT_LINE_CHARS)
    lighting: str | None = Field(default=None, max_length=MAX_SCRIPT_LINE_CHARS)
    # Facts that hold until a later shot changes them ("subject: state; …"); "" clears.
    continuity_state: str | None = Field(default=None, max_length=MAX_SCRIPT_LINE_CHARS)
    # Screen side and facing of each character ("CODE: screen-left, looks screen-right; …"); "" clears.
    screen_direction: str | None = Field(default=None, max_length=MAX_SCRIPT_LINE_CHARS)
    # Make this shot's first frame the scene's master frame (clears the scene's other master).
    is_scene_master: bool | None = None
    # What the operator sets for the shot (docs/CHARACTER_DNA_SPEC.md 8.1): intent, point of view,
    # each character's view and regions, prop states, reference role tags. Replaces the stored
    # state; null or {} clears it. Validated against the shot (422 shot_state_invalid).
    shot_state: ShotState | None = None
    # The camera of the shot's location set it is taken from (/locations/{code}/set/cameras); null
    # clears it. Stored in the shot state, after ``shot_state`` when both are sent.
    set_camera_id: str | None = Field(default=None, pattern=r"^cam_[0-9a-f]{8}$")
    # Spoken lines (MuseFlow v2 "Thoại"); replaces the shot's lines. [] removes them.
    dialogue_lines: list[DialogueLineIn] | None = Field(default=None, max_length=12)
    duration_seconds: float | None = Field(
        default=None, gt=0, le=MAX_SHOT_DURATION_SECONDS, allow_inf_nan=False
    )
    continuity_mode: Literal["standard", "frame_chain"] | None = None
    previous_shot_id: str | None = Field(default=None, min_length=1, max_length=64)
    first_frame_asset_id: str | None = Field(default=None, min_length=1, max_length=64)
    requires_reference_lock: bool | None = None
    reference_asset_ids: list[str] | None = Field(
        default=None, max_length=MAX_REFERENCE_ASSETS
    )
    approval_state: ShotApprovalState | None = None

    @field_validator("shot_size", "camera_motion", "composition", "action")
    @classmethod
    def _reject_blank_text(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("must not be blank")
        return value

    @field_validator("reference_asset_ids")
    @classmethod
    def _bounded_ids(cls, value: list[str] | None) -> list[str] | None:
        return _check_asset_ids(value)


class PipelineLintIssueOut(BaseModel):
    code: str
    severity: Literal["blocker", "warning", "info"]
    message: str
    field: str | None = None


class ScriptImportOut(BaseModel):
    script_revision_id: str
    version_number: int
    raw_content_preserved: bool
    diff_summary: str
    detected_characters: int
    detected_locations: int
    detected_scenes: int
    generated_shots: int
    warnings: list[str] = Field(default_factory=list)


class ScriptRevisionApplyIn(BaseModel):
    replace_existing: bool = Field(default=False)
    keep_story_bible: bool = Field(default=False, description="See ScriptImportIn.keep_story_bible.")


class ScriptRevisionOut(BaseModel):
    id: str
    project_id: str
    version_number: int
    # A plain string: revisions stored before the write enum may hold legacy values
    # such as "markdown" or "plaintext" (they were parsed with the same MuseFlow parser).
    source_format: str
    raw_content: str
    diff_summary: str
    is_approved: bool
    detected_characters: int
    detected_locations: int
    detected_scenes: int
    detected_shots: int
    warnings: list[str] = Field(default_factory=list)
    created_at: str


class StoryBibleEntryOut(BaseModel):
    id: str
    entry_type: Literal["character", "location", "style", "prop"]
    code_name: str
    display_name: str
    immutable_traits: str
    mutable_attributes: dict[str, JsonValue]
    reference_asset_ids: list[str]
    requires_reference_lock: bool


class StoryBibleUpsertOut(BaseModel):
    id: str
    code_name: str
    status: Literal["recompiled_downstream_shots"]


class ScriptTemplateOut(BaseModel):
    version: int
    content: str


class ScriptNormalizeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    raw_content: str = Field(..., min_length=5, max_length=MAX_SCRIPT_CHARS)
    connection_id: str = Field(..., min_length=1, max_length=64)
    # Chat model of the connection; the gateway's chat model by default.
    model_id: str | None = Field(default=None, min_length=1, max_length=128)


class ScriptIssueOut(BaseModel):
    code: str
    level: Literal["error", "warning"]
    line: int | None
    shot: str | None
    message: str


class ScriptValidateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    raw_content: str = Field(..., min_length=5, max_length=MAX_SCRIPT_CHARS)


class ScriptValidationOut(BaseModel):
    # museflow_v2: strict validation; museflow_v1: the lenient analyzer's warnings only.
    format: Literal["museflow_v2", "museflow_v1"]
    valid: bool
    issues: list[ScriptIssueOut]
    detected_characters: int
    detected_locations: int
    detected_scenes: int
    detected_shots: int


class ScriptNormalizationOut(BaseModel):
    id: str
    state: Literal["queued", "running", "succeeded", "failed"]
    connection_id: str
    model_id: str
    progress_done: int
    progress_total: int
    requests: int
    valid: bool
    result_content: str
    issues: list[ScriptIssueOut]
    error_message: str | None
    # Queued/running but silent for a while: the worker is gone; start a new normalization.
    stale: bool
    created_at: str
    finished_at: str | None


class DialogueLineOut(BaseModel):
    speaker: str
    at: float
    off_screen: bool
    delivery: str
    text: str


class ProjectShotOut(BaseModel):
    id: str
    scene_id: str
    sequence_index: int
    title: str
    subject_codes: list[str]
    location_code: str
    shot_size: str
    camera_motion: str
    composition: str
    action: str
    action_start: str
    action_end: str
    dialogue: str
    duration_seconds: float
    requires_reference_lock: bool
    reference_asset_ids: list[str]
    prompt_final: str
    negative_prompt: str
    prompt_hash: str
    lint_report: list[PipelineLintIssueOut]
    continuity_mode: str
    previous_shot_id: str | None
    next_shot_id: str | None
    first_frame_asset_id: str | None
    last_frame_asset_id: str | None
    selected_take_id: str | None
    approval_state: ShotApprovalState
    generation_state: ShotGenerationState
    # MuseFlow Script v2 fields (docs/SCRIPT_FORMAT_V2.md).
    camera_angle: str
    prop_codes: list[str]
    shot_negative_prompt: str
    audio_notes: str
    emotion: str
    lighting: str
    continuity_state: str
    screen_direction: str
    is_scene_master: bool
    shot_state: ShotState | None = None
    first_frame_qc: "FirstFrameQcResultOut | None" = None
    first_frame_prompt: str
    dialogue_lines: list[DialogueLineOut]
    outfit_overrides: dict[str, str]


class ShotReviewOut(BaseModel):
    id: str
    prompt_final: str
    prompt_hash: str
    lint_report: list[PipelineLintIssueOut]
    approval_state: ShotApprovalState
    generation_state: ShotGenerationState


class ProjectShotsExportOut(BaseModel):
    project_id: str
    shots: list[ProjectShotOut]


async def _recompile_project_shots(
    project_id: str, repository: StudioRepository
) -> list[ShotRecord]:
    """Recompile and commit prompts/lint state (kept for callers such as batch launch).

    Read-only list/export handlers must use ``StudioRepository.list_project_shots``
    directly; calling this helper writes to the database.
    """
    return await PipelineService(repository).recompile_project_shots(project_id)


@router.post(
    "/scripts/import",
    response_model=ScriptImportOut,
    status_code=status.HTTP_201_CREATED,
)
async def import_and_analyze_script(
    project_id: str,
    payload: ScriptImportIn,
    service: PipelineService = Depends(get_pipeline_service),
    actor: str = Depends(verify_single_admin),
) -> ScriptImportOut:
    result = await service.import_script(
        project_id,
        raw_content=payload.raw_content,
        source_format=payload.source_format.value,
        auto_apply_proposal=payload.auto_apply_proposal,
        replace_existing=payload.replace_existing,
        keep_story_bible=payload.keep_story_bible,
    )
    return ScriptImportOut(
        script_revision_id=result.revision.id,
        version_number=result.revision.version_number,
        raw_content_preserved=True,
        diff_summary=result.revision.diff_summary,
        detected_characters=len(result.proposal.characters),
        detected_locations=len(result.proposal.locations),
        detected_scenes=len(result.proposal.scenes),
        generated_shots=result.generated_shots,
        warnings=result.proposal.warnings,
    )


def _serialize_script_revision(rev: Any) -> ScriptRevisionOut:
    proposal = (
        rev.structured_proposal_json
        if isinstance(rev.structured_proposal_json, dict)
        else {}
    )
    chars = proposal.get("characters")
    locs = proposal.get("locations")
    scenes = proposal.get("scenes")
    shots = proposal.get("shots")
    warnings = proposal.get("warnings")
    return ScriptRevisionOut(
        id=rev.id,
        project_id=rev.project_id,
        version_number=rev.version_number,
        source_format=rev.source_format,
        raw_content=rev.raw_content,
        diff_summary=rev.diff_summary,
        is_approved=rev.is_approved,
        detected_characters=len(chars) if isinstance(chars, list) else 0,
        detected_locations=len(locs) if isinstance(locs, list) else 0,
        detected_scenes=len(scenes) if isinstance(scenes, list) else 0,
        detected_shots=len(shots) if isinstance(shots, list) else 0,
        warnings=[w for w in warnings if isinstance(w, str)]
        if isinstance(warnings, list)
        else [],
        created_at=rev.created_at.isoformat(),
    )


@router.get("/script-revisions", response_model=list[ScriptRevisionOut])
async def list_project_script_revisions(
    project_id: str,
    service: PipelineService = Depends(get_pipeline_service),
    actor: str = Depends(verify_single_admin),
) -> list[ScriptRevisionOut]:
    revisions = await service.list_script_revisions(project_id)
    return [_serialize_script_revision(rev) for rev in revisions]


@router.post("/script-revisions/{revision_id}/apply", response_model=ScriptImportOut)
async def apply_saved_script_revision(
    project_id: str,
    revision_id: str,
    payload: ScriptRevisionApplyIn,
    service: PipelineService = Depends(get_pipeline_service),
    actor: str = Depends(verify_single_admin),
) -> ScriptImportOut:
    result = await service.apply_script_revision(
        project_id,
        revision_id,
        replace_existing=payload.replace_existing,
        keep_story_bible=payload.keep_story_bible,
    )
    return ScriptImportOut(
        script_revision_id=result.revision.id,
        version_number=result.revision.version_number,
        raw_content_preserved=True,
        diff_summary=result.revision.diff_summary,
        detected_characters=len(result.proposal.characters),
        detected_locations=len(result.proposal.locations),
        detected_scenes=len(result.proposal.scenes),
        generated_shots=result.generated_shots,
        warnings=result.proposal.warnings,
    )


@router.get("/story-bible", response_model=list[StoryBibleEntryOut])
async def get_story_bible(
    project_id: str, repository: StudioRepository = Depends(get_studio_repository)
) -> list[StoryBibleEntryOut]:
    if not await repository.get_project(project_id):
        raise HTTPException(status_code=404, detail="Project không tồn tại.")
    rows = await repository.list_story_bible_entries(project_id)
    return [
        {
            "id": r.id,
            "entry_type": r.entry_type,
            "code_name": r.code_name,
            "display_name": r.display_name,
            "immutable_traits": r.immutable_traits,
            "mutable_attributes": r.mutable_attributes,
            "reference_asset_ids": r.reference_asset_ids,
            "requires_reference_lock": r.requires_reference_lock,
        }
        for r in rows
    ]


@router.post(
    "/story-bible",
    response_model=StoryBibleUpsertOut,
    status_code=status.HTTP_201_CREATED,
)
async def upsert_story_bible_entry(
    project_id: str,
    payload: BibleEntryCreateIn,
    service: PipelineService = Depends(get_pipeline_service),
    actor: str = Depends(verify_single_admin),
) -> StoryBibleUpsertOut:
    entry = await service.upsert_bible_entry(project_id, payload.model_dump())
    return {
        "id": entry.id,
        "code_name": entry.code_name,
        "status": "recompiled_downstream_shots",
    }


class QcCharacterOut(BaseModel):
    code: str
    present: bool
    # Null when no identity image of the character was sent: the check cannot say it matches one.
    matches_reference: bool | None
    screen_side: Literal["left", "center", "right", "absent"]
    # Screen side the face points to; checks made before 0015 have none.
    facing: Literal["left", "right", "camera", "away", "unknown"] = "unknown"
    notes: str = ""


class QcRuleResultOut(BaseModel):
    """One rule judged on the frame (docs/CHARACTER_DNA_SPEC.md 9.2–9.3)."""

    rule_id: str
    character: str
    status: Literal["not_applicable", "not_visible", "uncertain", "pass", "fail"]
    category: str | None = None
    severity: Literal["critical", "major", "minor"] | None = None
    seen: str = ""
    regions_seen: list[str] = Field(default_factory=list)
    timing_note: str = ""
    # Why the rule does not apply (not_applicable only).
    reason: str = ""
    # True until the rule's category is measured reliable (spec 13.4): a fail is advisory.
    unconfirmed: bool = True
    # The status of each independent description (two for a critical rule).
    calls: list[str] = Field(default_factory=list)
    coverage: str = ""


class QcPresenceOut(BaseModel):
    code: str
    observed: Literal["present", "absent", "unclear"]
    planned: Literal["in_frame", "out_of_frame"]


class QcUnexpectedOut(BaseModel):
    code: Literal["UNEXPECTED_CHARACTER_PRESENT", "UNEXPECTED_PERSON_PRESENT"]
    character: str | None = None
    description: str | None = None


class QcIdentityOut(BaseModel):
    """The identity group of the check (step 1D): absent when no character in reach has rules."""

    rules: list[QcRuleResultOut] = Field(default_factory=list)
    presence: list[QcPresenceOut] = Field(default_factory=list)
    unexpected: list[QcUnexpectedOut] = Field(default_factory=list)
    error: str | None = None


class FirstFrameRedrawOut(BaseModel):
    """Automatic redraws after a check that did not pass (services/frame_redraw.py)."""

    attempts: int
    # Each checked attempt: its asset and the number of faults the check found.
    history: list[dict[str, Any]] = Field(default_factory=list)
    closed: bool = False
    # The attempt kept when the redraws ran out (the fewest faults).
    kept: str | None = None


class FirstFrameQcResultOut(BaseModel):
    """Latest check of the first frame (``application/frame_qc_service.py``)."""

    state: Literal["queued", "running", "done", "failed"]
    asset_id: str | None = None
    # False when the shot's first frame changed after this check.
    current: bool
    # True when an older, less strict version of the check made it (services/frame_qc.QC_VERSION).
    outdated: bool
    verdict: Literal["pass", "review"] | None = None
    characters: list[QcCharacterOut] = Field(default_factory=list)
    framing_ok: bool | None = None
    continuity_ok: bool | None = None
    direction_ok: bool | None = None
    issues: list[str] = Field(default_factory=list)
    # Minor rule fails: shown on the frame, the verdict unchanged (spec 9.4).
    warnings: list[str] = Field(default_factory=list)
    # Critical rules the check could not judge on a visible region: the reason for review.
    needs_a_look: list[str] = Field(default_factory=list)
    identity: QcIdentityOut | None = None
    error: str | None = None
    queued_at: str | None = None
    checked_at: str | None = None
    redraw: FirstFrameRedrawOut | None = None


def _qc_out(s: ShotRecord) -> dict[str, Any] | None:
    qc = s.first_frame_qc
    if not isinstance(qc, dict) or qc.get("state") not in ("queued", "running", "done", "failed"):
        return None
    keys = ("state", "asset_id", "verdict", "characters", "framing_ok", "continuity_ok", "direction_ok",
            "issues", "warnings", "needs_a_look", "identity", "error", "queued_at", "checked_at", "redraw")
    out = {key: qc[key] for key in keys if key in qc}
    out["current"] = bool(s.first_frame_asset_id) and qc.get("asset_id") == s.first_frame_asset_id
    out["outdated"] = qc.get("state") == "done" and qc.get("qc_version", 1) != QC_VERSION
    return out


def _serialize_project_shot(s: ShotRecord) -> dict[str, Any]:
    return {
        "id": s.id,
        "scene_id": s.scene_id,
        "sequence_index": s.sequence_index,
        "title": s.title,
        "subject_codes": s.subject_codes,
        "location_code": s.location_code,
        "shot_size": s.shot_size,
        "camera_motion": s.camera_motion,
        "composition": s.composition,
        "action": s.action,
        "action_start": s.action_start,
        "action_end": s.action_end,
        "dialogue": s.dialogue,
        "duration_seconds": s.duration_seconds,
        "requires_reference_lock": s.requires_reference_lock,
        "reference_asset_ids": s.reference_asset_ids,
        "prompt_final": s.prompt_final,
        "negative_prompt": s.negative_prompt,
        "prompt_hash": s.prompt_hash,
        "lint_report": s.lint_report_json,
        "continuity_mode": s.continuity_mode,
        "previous_shot_id": s.previous_shot_id,
        "next_shot_id": s.next_shot_id,
        "first_frame_asset_id": s.first_frame_asset_id,
        "last_frame_asset_id": s.last_frame_asset_id,
        "selected_take_id": s.selected_take_id,
        "approval_state": s.approval_state,
        "generation_state": s.generation_state,
        "camera_angle": s.camera_angle,
        "prop_codes": list(s.prop_codes or []),
        "shot_negative_prompt": s.shot_negative_prompt or "",
        "audio_notes": s.audio_notes or "",
        "emotion": s.emotion or "",
        "lighting": s.lighting or "",
        "continuity_state": s.continuity_state or "",
        "screen_direction": s.screen_direction or "",
        "is_scene_master": bool(s.is_scene_master),
        # A stored state that no longer validates is shown as none (write paths validate).
        "shot_state": stored_shot_state(s.shot_state) if s.shot_state else None,
        "first_frame_qc": _qc_out(s),
        "first_frame_prompt": s.first_frame_prompt or "",
        "dialogue_lines": list(s.dialogue_lines or []),
        "outfit_overrides": dict(s.outfit_overrides or {}),
    }


@router.get("/shots", response_model=list[ProjectShotOut])
async def list_project_shots(
    project_id: str,
    repository: StudioRepository = Depends(get_studio_repository),
) -> list[ProjectShotOut]:
    """Return stored prompt/lint state without recompiling or committing any writes."""
    shots = await repository.list_project_shots(project_id)
    if shots is None:
        raise HTTPException(status_code=404, detail="Project không tồn tại.")
    return [_serialize_project_shot(shot) for shot in shots]


@router.patch("/shots/{shot_id}", response_model=ShotReviewOut)
async def update_and_review_shot(
    project_id: str,
    shot_id: str,
    payload: ShotUpdateIn,
    service: PipelineService = Depends(get_pipeline_service),
    actor: str = Depends(verify_single_admin),
) -> ShotReviewOut:
    updates = payload.model_dump(exclude_unset=True)
    if payload.dialogue_lines is not None:
        # Each stored line is complete (defaults and the derived off_screen included).
        updates["dialogue_lines"] = [line.model_dump() for line in payload.dialogue_lines]
    shot = await service.update_shot(project_id, shot_id, updates)
    return {
        "id": shot.id,
        "prompt_final": shot.prompt_final,
        "prompt_hash": shot.prompt_hash,
        "lint_report": shot.lint_report_json,
        "approval_state": shot.approval_state,
        "generation_state": shot.generation_state,
    }


class CharacterStateOut(BaseModel):
    """One cast member as the shot's prompts and checks see them; ``sources`` says, per field,
    whether it comes from the shot state, the legacy screen direction or a default."""

    code: str
    outfit_id: str | None
    outfit_source: Literal["shot_state", "scene_entry", "carried", "active", "none"]
    unlinked_outfit: str
    expression: str | None
    camera_view: CameraView
    head_turn: str
    face_view: Literal["front", "three_quarter", "profile", "none", "unknown"]
    face_side: Literal["character_left", "character_right"] | None
    view_sentence: str
    screen_position: str
    eyeline_direction: str
    eyeline_target: str | None
    movement_direction: str
    clip_regions: list[str]
    regions_source: Literal["shot_state", "derived", "pov"]
    opening_regions: list[str]
    sources: dict[str, str]


class ShotStateViewOut(BaseModel):
    shot_id: str
    stored: ShotState
    intent: str
    intent_source: Literal["operator", "default"]
    pov: PovSource | None
    characters: list[CharacterStateOut]
    # The screen direction the prompts use: carried in the scene, with the shot state applied.
    screen_direction: str
    # Prop instance states when the shot starts, the shot's own, and when it ends (null = unknown).
    props_start: dict[str, PropState | None]
    props_own: dict[str, PropState]
    props_end: dict[str, PropState | None]
    prop_owners: dict[str, str | None]
    issues: list[PipelineLintIssueOut]


@router.get("/shots/{shot_id}/state", response_model=ShotStateViewOut)
async def get_shot_state(
    project_id: str, shot_id: str, service: PipelineService = Depends(get_pipeline_service)
) -> ShotStateViewOut:
    """The shot's stored state and everything derived from it (read-only, nothing is written)."""
    shot, context = await service.shot_state_view(project_id, shot_id)
    effective = context.effective
    props = context.props
    return ShotStateViewOut(
        shot_id=shot.id,
        stored=context.stored,
        intent=effective.intent,
        intent_source=effective.intent_source,
        pov=effective.pov,
        characters=[
            CharacterStateOut(
                code=c.code, outfit_id=c.outfit_id, outfit_source=c.outfit_source, unlinked_outfit=c.unlinked_outfit,
                expression=c.expression, camera_view=c.camera_view, head_turn=c.head_turn,
                face_view=c.face_view.view, face_side=c.face_view.side, view_sentence=context.views.get(c.code, ""),
                screen_position=c.screen_position, eyeline_direction=c.eyeline_direction,
                eyeline_target=c.eyeline_target, movement_direction=c.movement_direction,
                clip_regions=c.clip_regions, regions_source=c.regions_source, opening_regions=c.opening_regions,
                sources=c.sources,
            )
            for c in effective.characters.values()
        ],
        screen_direction=context.direction,
        props_start=props.start if props else {},
        props_own=props.own if props else {},
        props_end=props.end if props else {},
        prop_owners=props.owners if props else {},
        issues=[{"code": i.code, "severity": i.severity, "message": i.message, "field": i.field} for i in context.issues],
    )


class SceneOut(BaseModel):
    id: str
    scene_index: int
    title: str
    location_code: str
    entry_state: SceneEntryState | None
    # The link in effect: the operator's, else story_start for the first scene, else continues_previous.
    link: Literal["story_start", "continues_previous", "new_sequence"]
    link_source: Literal["operator", "default"]
    # Each character's outfit id when the scene starts (inherited through every link, D47).
    outfits: dict[str, str]
    issues: list[PipelineLintIssueOut]


class SceneUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # How the scene starts (docs/CHARACTER_DNA_SPEC.md 8.2), with an explicit link; null returns to the default link.
    entry_state: SceneEntryState | None = None


def _scene_out(scene: SceneRecord, timeline: Timeline) -> SceneOut:
    link, source = timeline.scene_links.get(scene.id, ("continues_previous", "default"))
    return SceneOut(
        id=scene.id, scene_index=scene.scene_index, title=scene.title, location_code=scene.location_code,
        entry_state=stored_entry_state(scene.entry_state), link=link, link_source=source,
        outfits=timeline.scene_outfits.get(scene.id, {}),
        issues=[{"code": i.code, "severity": i.severity, "message": i.message, "field": i.field}
                for i in timeline.scene_issues.get(scene.id, [])],
    )


@router.get("/scenes", response_model=list[SceneOut])
async def list_scenes(project_id: str, service: PipelineService = Depends(get_pipeline_service)) -> list[SceneOut]:
    scenes, timeline = await service.list_scenes(project_id)
    return [_scene_out(scene, timeline) for scene in scenes]


@router.patch("/scenes/{scene_id}", response_model=SceneOut)
async def update_scene(
    project_id: str,
    scene_id: str,
    payload: SceneUpdateIn,
    service: PipelineService = Depends(get_pipeline_service),
    actor: str = Depends(verify_single_admin),
) -> SceneOut:
    entry_state = payload.entry_state.model_dump(mode="json", exclude_none=True) if payload.entry_state else None
    await service.update_scene_entry_state(project_id, scene_id, entry_state)
    scenes, timeline = await service.list_scenes(project_id)
    return _scene_out(next(s for s in scenes if s.id == scene_id), timeline)


_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _csv_safe(value: Any) -> Any:
    """Neutralise spreadsheet formula injection (CWE-1236) in exported text cells."""
    if isinstance(value, str) and value.startswith(_CSV_FORMULA_PREFIXES):
        return "'" + value
    return value


@router.get(
    "/shots/export",
    responses={
        200: {
            "model": ProjectShotsExportOut,
            "description": "Download project shots as JSON or CSV.",
            "content": {"text/csv": {"schema": {"type": "string"}}},
        }
    },
)
async def export_shot_list(
    project_id: str,
    format: Literal["json", "csv"] = "json",
    repository: StudioRepository = Depends(get_studio_repository),
) -> Response:
    shot_records = await repository.list_project_shots(project_id)
    if shot_records is None:
        raise HTTPException(status_code=404, detail="Project không tồn tại.")
    shots = [_serialize_project_shot(shot) for shot in shot_records]
    if format.lower() == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(
            [
                "sequence_index",
                "shot_id",
                "title",
                "location_code",
                "subject_codes",
                "shot_size",
                "camera_motion",
                "duration_seconds",
                "approval_state",
                "generation_state",
                "prompt_hash",
                "prompt_final",
            ]
        )
        for s in shots:
            writer.writerow(
                [
                    _csv_safe(cell)
                    for cell in [
                        s["sequence_index"],
                        s["id"],
                        s["title"],
                        s["location_code"],
                        "|".join(s["subject_codes"]),
                        s["shot_size"],
                        s["camera_motion"],
                        s["duration_seconds"],
                        s["approval_state"].value
                        if hasattr(s["approval_state"], "value")
                        else s["approval_state"],
                        s["generation_state"].value
                        if hasattr(s["generation_state"], "value")
                        else s["generation_state"],
                        s["prompt_hash"],
                        s["prompt_final"],
                    ]
                ]
            )
        return Response(
            content=buf.getvalue(),
            media_type="text/csv; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="{project_id}_shots.csv"'
            },
        )
    return Response(
        content=json.dumps(
            {"project_id": project_id, "shots": shots}, ensure_ascii=False, indent=2
        ),
        media_type="application/json",
    )


def _serialize_normalization(job: Any) -> ScriptNormalizationOut:
    return ScriptNormalizationOut(
        id=job.id,
        state=job.state,
        connection_id=job.connection_id,
        model_id=job.model_id,
        progress_done=job.progress_done,
        progress_total=job.progress_total,
        requests=job.requests,
        valid=job.valid,
        result_content=job.result_content or "",
        issues=job.issues_json or [],
        error_message=job.error_message_redacted,
        stale=is_normalization_stale(job),
        created_at=job.created_at.isoformat(),
        finished_at=job.finished_at.isoformat() if job.finished_at else None,
    )


@router.get("/scripts/v2-template", response_model=ScriptTemplateOut)
async def get_script_v2_template(project_id: str) -> ScriptTemplateOut:
    """The documented MuseFlow v2 example, as a starting point in the script editor."""
    return ScriptTemplateOut(version=2, content=V2_EXAMPLE)


@router.post(
    "/scripts/normalize",
    response_model=ScriptNormalizationOut,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_script_normalization(
    project_id: str,
    payload: ScriptNormalizeIn,
    request: Request,
    service: ScriptNormalizationService = Depends(get_script_normalization_service),
    actor: str = Depends(verify_single_admin),
) -> ScriptNormalizationOut:
    """Draft a MuseFlow v2 version of any script with the connection's chat model.

    Nothing is applied: the operator reviews the draft and imports it like any script.
    """
    job = await service.create_job(
        project_id,
        raw_content=payload.raw_content,
        connection_id=payload.connection_id,
        model_id=payload.model_id,
    )
    await schedule_normalization_job(request, job.id)
    return _serialize_normalization(job)


@router.get("/scripts/normalize/{job_id}", response_model=ScriptNormalizationOut)
async def get_script_normalization(
    project_id: str,
    job_id: str,
    service: ScriptNormalizationService = Depends(get_script_normalization_service),
    actor: str = Depends(verify_single_admin),
) -> ScriptNormalizationOut:
    return _serialize_normalization(await service.get_job(project_id, job_id))


@router.post("/scripts/validate", response_model=ScriptValidationOut)
async def validate_script(
    project_id: str,
    payload: ScriptValidateIn,
    service: PipelineService = Depends(get_pipeline_service),
    actor: str = Depends(verify_single_admin),
) -> ScriptValidationOut:
    """Check a script without saving a revision or touching the project."""
    return ScriptValidationOut(**await service.validate_script(project_id, payload.raw_content))
