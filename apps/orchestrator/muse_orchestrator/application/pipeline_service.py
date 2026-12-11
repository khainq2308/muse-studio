"""Script-to-shot pipeline use cases (M2): script import, Story Bible, shot review.

All mutations follow one rule: stage changes, flush, recompile prompts/lint in the SAME
transaction, then commit once. A failure anywhere leaves the database untouched.
"""

from __future__ import annotations

import dataclasses

import asyncio
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import delete, func, select
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError

from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import (
    GenerationDispatchLeaseRecord,
    GenerationTaskRecord,
    Project,
    ACTIVE_GENERATION_TASK_STATES,
    SceneRecord,
    ScriptRevision,
    ShotApprovalState,
    ShotGenerationState,
    ShotRecord,
    ShotTakeRecord,
    StoryBibleEntry,
)
from muse_orchestrator.core.config import settings
from muse_orchestrator.services.character_prompt import budget_for
from muse_orchestrator.services.reference_prompts import style_reference_id
from muse_orchestrator.services.reference_selection import budget_issues
from muse_orchestrator.services.prompt_compiler import (
    CharacterLock,
    LintIssue,
    LocationLock,
    PromptCompiler,
    ShotSpec,
    StyleBibleLock,
    location_is_interior,
)
from muse_orchestrator.services.generation_guards import prompt_version_of
from muse_orchestrator.services.post_camera_move import post_camera_move
from muse_orchestrator.services.continuity_state import carry_forward
from muse_orchestrator.services.character_dna import is_v2 as is_dna_v2
from muse_orchestrator.services.set_design import (
    SET_KEY,
    behind_camera_issues,
    camera_sentence,
    carry_set,
    find_camera,
    stored_set,
)
from muse_orchestrator.services.character_references import typed_reference_mode
from muse_orchestrator.services.screen_direction import for_cast
from muse_orchestrator.services.continuity_state import scene_carried
from muse_orchestrator.services.prop_states import Timeline
from muse_orchestrator.services.shot_context import (
    ShotContext,
    build_context,
    dna_blocks,
    identity_locks,
    load_shot_context,
    outfit_and_expression_ids,
    project_timeline,
    prop_lines,
    ready_profiles,
)
from muse_orchestrator.services.shot_state import (
    SceneEntryState,
    ShotState,
    ShotStateError,
    check_props,
    check_shot_state,
    parse_shot_state,
    pruned_shot_state,
)
from muse_orchestrator.services.script_v2 import InheritedBible, analyze_v2, is_v2
from muse_orchestrator.services.script_parser import (
    ParsedScriptProposal,
    ScriptAnalyzerService,
    ScriptParseError,
    ScriptValidationError,
)

# Tasks in these states still own the shot: recompiles must not rewrite its state and
# destructive re-imports must not delete it.
ACTIVE_TASK_STATES = frozenset(ACTIVE_GENERATION_TASK_STATES)
_DEFAULT_NEGATIVE_CONSTRAINTS = ["3d cgi"]


def script_error(exc: ScriptParseError) -> ApplicationError:
    """422 for an unusable script; a v2 validation failure carries every issue with its line."""
    if isinstance(exc, ScriptValidationError):
        return ApplicationError(
            422, {"message": str(exc), "issues": exc.issues}, category="script_validation", retryable=False
        )
    return ApplicationError(422, str(exc))

# Project language code -> the language named in an audio prompt ("says in Vietnamese").
_SPOKEN_LANGUAGES = {"vi": "Vietnamese", "en": "English", "ja": "Japanese"}


def _string_list(value: Any, default: list[str]) -> list[str]:
    """Coerce legacy/invalid bible data so one bad row can never 500 every recompile."""
    if isinstance(value, list):
        return [item for item in value if isinstance(item, str)]
    return list(default)


def _string_value(value: Any, default: str) -> str:
    return value if isinstance(value, str) and value.strip() else default


@dataclass(frozen=True)
class ShotPromptHashes:
    """The current prompt hash of a shot and its computed (never persisted) legacy hash.

    ``legacy`` is the hash the shot had before informative action_start/action_end entered
    the prompt; it equals ``current`` when the shot has no informative boundaries.
    """

    current: str
    legacy: str

    def take_is_current(
        self, take_prompt_hash: str, task: GenerationTaskRecord | None
    ) -> bool:
        """Whether a selected take still matches this shot's prompt.

        The legacy hash is accepted only for a take whose task predates the prompt
        version marker (enqueued before the upgrade). A take rendered afterwards on a shot
        with empty/generic boundaries also carries the legacy-equal hash; accepting it
        would hide a later boundary edit forever.
        """
        if take_prompt_hash == self.current:
            return True
        return (
            take_prompt_hash == self.legacy
            and task is not None
            and prompt_version_of(task) is None
        )


@dataclass
class ScriptImportResult:
    revision: ScriptRevision
    proposal: ParsedScriptProposal
    generated_shots: int


def _with_camera_anchors(
    locations: dict[str, LocationLock], values: dict[str, Any], entries: dict[str, Any]
) -> dict[str, LocationLock]:
    """The locations of one shot: a shot taken from a set camera describes its location by the camera
    sentence, as its first frame does, instead of the location's own (maybe one-camera) layout."""
    found = _set_camera_of(values, entries)
    code = values.get("location_code") or ""
    if found is None or code not in locations:
        return locations
    return {**locations, code: dataclasses.replace(locations[code], spatial_anchors=camera_sentence(*found))}


def _set_camera_of(values: dict[str, Any], entries: dict[str, Any]) -> tuple[Any, Any] | None:
    state = values.get("shot_state")
    camera_id = state.get("set_camera") if isinstance(state, dict) else None
    entry = entries.get(values.get("location_code") or "")
    if not camera_id or entry is None or entry.entry_type != "location":
        return None
    design = stored_set(entry.mutable_attributes)
    camera = find_camera(design, camera_id)
    return (design, camera) if design is not None and camera is not None else None


def _set_camera_issues(values: dict[str, Any], entries: dict[str, Any]) -> list[tuple[str, str]]:
    """Set objects the shot's opening names that stand behind its set camera (SET_CAMERA_BEHIND)."""
    found = _set_camera_of(values, entries)
    if found is None:
        return []
    design, camera = found
    opening = values.get("action_start") or values.get("action") or ""
    return behind_camera_issues(design, camera, [values.get("composition") or "", opening])


def _guard_set_design(existing: StoryBibleEntry | None, values: dict[str, Any]) -> None:
    """A Story Bible upsert may carry a location's set design only unchanged; it is edited through
    ``/locations/{code}/set`` (services/set_design.py). Leaving it out keeps it."""
    incoming = values.get("mutable_attributes") or {}
    current = (existing.mutable_attributes or {}) if existing is not None else {}
    if SET_KEY in incoming and incoming.get(SET_KEY) != current.get(SET_KEY):
        raise ApplicationError(
            409,
            "Bố cục phim trường của bối cảnh được sửa qua /locations/{code}/set.",
            category="set_design_protected",
            retryable=False,
        )


def _guard_dna_v2(existing: StoryBibleEntry | None, values: dict[str, Any]) -> None:
    """A Story Bible upsert may carry a DNA version-2 profile only unchanged.

    The version-2 profile is edited through ``/story-bible/{code}/dna`` (docs/CHARACTER_DNA_SPEC.md
    step 1A), where provenance and approvals are enforced. An editor that still writes the seven
    version-1 fields would otherwise overwrite the profile.
    """
    incoming = values.get("mutable_attributes") or {}
    current = (existing.mutable_attributes or {}) if existing is not None else {}
    if is_dna_v2(current) and incoming.get("dna") != current.get("dna"):
        raise ApplicationError(
            409,
            "Nhân vật dùng DNA v2; sửa DNA qua /story-bible/{code}/dna.",
            category="dna_v2_protected",
            retryable=False,
        )
    if (
        existing is not None and "reference_asset_ids" in values
        and list(values["reference_asset_ids"] or []) != list(existing.reference_asset_ids or [])
        and typed_reference_mode(current)
    ):
        raise ApplicationError(
            409,
            "Ảnh tham chiếu của nhân vật này được quản lý theo loại; sửa qua /story-bible/{code}/dna/references.",
            category="dna_v2_protected",
            retryable=False,
        )
    if not is_dna_v2(current) and is_dna_v2(incoming):
        raise ApplicationError(
            422,
            "DNA v2 được tạo bằng /story-bible/{code}/dna/upgrade, không qua upsert.",
            category="dna_v2_protected",
            retryable=False,
        )



def _post_move_direction(camera_motion: str | None, feeds_frame_chain: bool, frame_chained: bool = False) -> str:
    """'in'/'out' when the export makes this shot's camera move, '' when the model does."""
    if not settings.post_camera_moves:
        return ""
    move = post_camera_move(camera_motion or "", feeds_frame_chain=feeds_frame_chain, frame_chained=frame_chained)
    return move.direction if move else ""

class PipelineService:
    def __init__(self, repository: StudioRepository) -> None:
        self.repository = repository

    # --- shared helpers -------------------------------------------------------------

    async def require_project(self, project_id: str) -> Project:
        project = await self.repository.get_project(project_id)
        if project is None:
            raise ApplicationError(404, "Project không tồn tại.")
        return project

    async def _lock_project(self, project_id: str) -> None:
        """Serialise allocators on the parent row (no-op on SQLite, row lock on PostgreSQL)."""
        await self.repository.session.execute(
            select(Project.id).where(Project.id == project_id).with_for_update()
        )

    async def active_task_shot_ids(self, project_id: str) -> set[str]:
        tasks = await self.repository.list_project_generation_tasks(project_id)
        return {task.shot_id for task in tasks if task.state in ACTIVE_TASK_STATES}

    async def count_project_takes(self, project_id: str) -> int:
        result = await self.repository.session.execute(
            select(func.count(ShotTakeRecord.id)).where(
                ShotTakeRecord.project_id == project_id
            )
        )
        return int(result.scalar_one())

    async def validate_project_asset_references(
        self, project_id: str, asset_ids: list[str] | None
    ) -> None:
        requested_ids = set(asset_ids or [])
        if not requested_ids:
            return
        project_asset_ids = set(
            await self.repository.list_project_asset_ids(project_id)
        )
        if not requested_ids.issubset(project_asset_ids):
            raise ApplicationError(
                422, "Mọi reference_asset_ids phải thuộc project đang thao tác."
            )

    # --- prompt compilation ---------------------------------------------------------

    async def recompile_project_shots(
        self, project_id: str, *, commit: bool = True
    ) -> list[ShotRecord]:
        """Recompile prompts/lint state and (optionally) commit the current transaction."""
        shots, _hashes = await self.recompile_project_shots_with_prompt_hashes(
            project_id, commit=commit
        )
        return shots

    async def recompile_project_shots_with_prompt_hashes(
        self, project_id: str, *, commit: bool = True
    ) -> tuple[list[ShotRecord], dict[str, ShotPromptHashes]]:
        """Recompile like ``recompile_project_shots`` and return, per shot id, the current
        and computed legacy prompt hash (see ``ShotPromptHashes.take_is_current``), so
        takes rendered before boundaries entered the prompt are not all invalidated.
        """
        result = await self._compile(project_id)
        assert isinstance(result, tuple)
        if commit:
            await self.repository.commit_pipeline_changes()
        return result

    async def dry_run_shot_lint(
        self, project_id: str, shot_id: str, overrides: dict[str, Any]
    ) -> list[dict[str, Any]]:
        """Compile the would-be state of one shot without mutating anything."""
        result = await self._compile(
            project_id, dry_run_shot_id=shot_id, dry_run_overrides=overrides
        )
        assert isinstance(result, list)
        return result

    async def _compile(
        self,
        project_id: str,
        *,
        dry_run_shot_id: str | None = None,
        dry_run_overrides: dict[str, Any] | None = None,
    ) -> tuple[list[ShotRecord], dict[str, ShotPromptHashes]] | list[dict[str, Any]]:
        proj = await self.require_project(project_id)
        bible_rows = await self.repository.list_story_bible_entries(project_id)
        available_assets = set(await self.repository.list_project_asset_ids(project_id))

        characters: dict[str, CharacterLock] = {}
        locations: dict[str, LocationLock] = {}
        props: dict[str, str] = {}
        spoken_language = _SPOKEN_LANGUAGES.get(proj.language, proj.language)
        style_lock = StyleBibleLock(
            medium=proj.style_preset,
            art_direction="Cinematic Anime",
            color_palette="Balanced contrast",
            negative_constraints=["3d cgi", "deformed hands"],
            spoken_language=spoken_language,
        )
        for b in sorted(bible_rows, key=lambda row: (row.entry_type, row.code_name)):
            attrs = (
                b.mutable_attributes if isinstance(b.mutable_attributes, dict) else {}
            )
            if b.entry_type == "character":
                req_asset = (
                    b.reference_asset_ids[0]
                    if (b.requires_reference_lock and b.reference_asset_ids)
                    else (
                        "MISSING_REQUIRED_CHAR_REF"
                        if b.requires_reference_lock
                        else None
                    )
                )
                characters[b.code_name] = CharacterLock(
                    character_id=b.code_name,
                    name=b.display_name,
                    immutable_traits=b.immutable_traits,
                    current_outfit=str(attrs.get("current_outfit", "default outfit")),
                    required_ref_asset_id=req_asset,
                    voice=_string_value(attrs.get("voice"), ""),
                )
            elif b.entry_type == "location":
                locations[b.code_name] = LocationLock(
                    location_id=b.code_name,
                    name=b.display_name,
                    spatial_anchors=b.immutable_traits,
                    lighting_rule=str(attrs.get("lighting_rule", "natural lighting")),
                    time_of_day=str(attrs.get("time_of_day", "day")),
                    interior=location_is_interior(
                        b.display_name, b.immutable_traits, attrs.get("space")
                    ),
                )
            elif b.entry_type == "style":
                style_lock = StyleBibleLock(
                    medium=b.display_name,
                    art_direction=b.immutable_traits,
                    color_palette=_string_value(
                        attrs.get("color_palette"), "cinematic"
                    ),
                    negative_constraints=_string_list(
                        attrs.get(
                            "negative_constraints", _DEFAULT_NEGATIVE_CONSTRAINTS
                        ),
                        _DEFAULT_NEGATIVE_CONSTRAINTS,
                    ),
                    forbidden_terms=_string_list(attrs.get("forbidden_terms", []), []),
                    audio_in_video=attrs.get("audio_in_video") is True,
                    narrator_voice=_string_value(attrs.get("narrator_voice"), ""),
                    spoken_language=spoken_language,
                )
            elif b.entry_type == "prop":
                props[b.code_name] = b.immutable_traits or b.display_name

        shots = await self.repository.list_project_shots(project_id)
        if shots is None:
            raise ApplicationError(404, "Project không tồn tại.")
        # Shot state (docs/CHARACTER_DNA_SPEC.md 8): the prop timeline runs over the whole project,
        # so a dry run sees the would-be state of its shot in every later shot.
        scenes = await self.repository.list_project_scenes(project_id)
        entries_by_code = {b.code_name: b for b in bible_rows}
        names = {code: lock.name for code, lock in characters.items()}
        profiles = ready_profiles(bible_rows)
        budget = budget_for(settings.prompt_budgets)
        style_entry = next((b for b in bible_rows if b.entry_type == "style"), None)
        style_image = style_reference_id(style_entry)
        timeline = project_timeline(
            scenes, shots, bible_rows,
            overrides={dry_run_shot_id: dry_run_overrides} if dry_run_shot_id and dry_run_overrides is not None else None,
        )
        busy_shot_ids = (
            set()
            if dry_run_overrides is not None
            else await self.active_task_shot_ids(project_id)
        )

        # Shots another shot frame-chains from keep the model's camera move (services/post_camera_move.py).
        feeds_frame_chain = {
            row.previous_shot_id for row in shots if row.continuity_mode == "frame_chain" and row.previous_shot_id
        }
        previous_spec: ShotSpec | None = None
        # Each scene's own continuity states so far, to carry the facts forward shot by shot.
        scene_states: dict[str, list[str]] = {}
        scene_directions: dict[str, list[str]] = {}
        dry_run_lint: list[dict[str, Any]] = []
        prompt_hashes: dict[str, ShotPromptHashes] = {}
        for s in shots:
            values: dict[str, Any] = {
                "subject_codes": s.subject_codes,
                "location_code": s.location_code,
                "shot_size": s.shot_size,
                "camera_angle": s.camera_angle,
                "camera_motion": s.camera_motion,
                "composition": s.composition,
                "action": s.action,
                "action_start": s.action_start,
                "action_end": s.action_end,
                "continuity_notes": s.continuity_notes,
                "duration_seconds": s.duration_seconds,
                "aspect_ratio": s.aspect_ratio,
                "requires_reference_lock": s.requires_reference_lock,
                "reference_asset_ids": s.reference_asset_ids,
                "outfit_overrides": s.outfit_overrides,
                "prop_codes": s.prop_codes,
                "dialogue_lines": s.dialogue_lines,
                "audio_notes": s.audio_notes,
                "emotion": s.emotion,
                "lighting": s.lighting,
                "continuity_state": s.continuity_state,
                "screen_direction": s.screen_direction,
                "shot_negative_prompt": s.shot_negative_prompt,
                "shot_state": s.shot_state,
            }
            if dry_run_overrides is not None and s.id == dry_run_shot_id:
                values.update(
                    {k: v for k, v in dry_run_overrides.items() if k in values}
                )
            states = scene_states.setdefault(s.scene_id, [])
            states.append(values["continuity_state"] or "")
            effective_state = carry_forward(states)[-1]
            directions = scene_directions.setdefault(s.scene_id, [])
            directions.append(values["screen_direction"] or "")
            effective_directions = carry_forward(directions)
            context = build_context(
                shot=s, values=values, names=names, entries=entries_by_code,
                timeline=timeline, profiles=profiles, continuity=effective_state,
                direction=for_cast(
                    effective_directions[-1],
                    [(c, characters[c].name) for c in values["subject_codes"] or [] if c in characters],
                    [(c, lock.name) for c, lock in characters.items()],
                ),
            )
            spec = ShotSpec(
                shot_id=s.id,
                scene_id=s.scene_id,
                sequence_index=s.sequence_index,
                subject_ids=list(values["subject_codes"] or []),
                location_id=values["location_code"],
                shot_size=values["shot_size"],
                camera_angle=values["camera_angle"],
                camera_motion=values["camera_motion"],
                composition=values["composition"],
                action=values["action"],
                action_start=values["action_start"],
                action_end=values["action_end"],
                continuity_notes=values["continuity_notes"],
                duration_seconds=values["duration_seconds"],
                aspect_ratio=values["aspect_ratio"],
                requires_reference_lock=values["requires_reference_lock"],
                reference_asset_ids=list(values["reference_asset_ids"] or []),
                outfit_overrides=dict(values["outfit_overrides"] or {}),
                prop_ids=list(values["prop_codes"] or []),
                dialogue_lines=list(values["dialogue_lines"] or []),
                audio_notes=values["audio_notes"] or "",
                emotion=values["emotion"] or "",
                lighting=values["lighting"] or "",
                continuity_state=effective_state,
                continuity_mode=s.continuity_mode or "standard",
                previous_shot_id=s.previous_shot_id,
                post_camera_move=_post_move_direction(
                    values["camera_motion"], s.id in feeds_frame_chain,
                    s.continuity_mode == "frame_chain" and bool(s.previous_shot_id),
                ),
                screen_direction=context.direction,
                previous_screen_direction=effective_directions[-2] if len(effective_directions) > 1 else "",
                own_screen_direction=values["screen_direction"] or "",
                negative_extra=values["shot_negative_prompt"] or "",
                character_views=context.views,
                prop_states=prop_lines(context.shot_props),
                dna_blocks=dna_blocks(context, profiles, names, budget, kind="full_shot"),
                video_locks=(
                    identity_locks(context, profiles, names, budget, effective_state)
                    if settings.video_identity_locks else []
                ),
            )
            compiled = PromptCompiler.compile_and_lint(
                shot=spec,
                style=style_lock,
                characters=characters,
                locations=_with_camera_anchors(locations, values, entries_by_code),
                available_assets=available_assets,
                previous_shot=previous_spec,
                props=props,
            )
            compiled.lint_issues.extend(
                LintIssue(i.code, i.severity, i.message, i.field) for i in context.issues
            )
            compiled.lint_issues.extend(
                LintIssue(code, "warning", message, "composition")
                for code, message in _set_camera_issues(values, entries_by_code)
            )
            compiled.lint_issues.extend(
                LintIssue(code, severity, message, lint_field)
                for code, severity, message, lint_field in budget_issues(
                    style=style_image, operator=list(values["reference_asset_ids"] or []),
                    tags=context.effective.reference_tags,
                )
            )
            previous_spec = spec
            lint = [
                {
                    "code": i.code,
                    "severity": i.severity,
                    "message": i.message,
                    "field": i.field,
                }
                for i in compiled.lint_issues
            ]
            if dry_run_overrides is not None:
                if s.id == dry_run_shot_id:
                    dry_run_lint = lint
                continue
            s.prompt_final = compiled.prompt_final
            s.motion_prompt = compiled.motion_prompt
            s.negative_prompt = compiled.negative_prompt
            s.prompt_hash = compiled.prompt_hash
            prompt_hashes[s.id] = ShotPromptHashes(
                current=compiled.prompt_hash, legacy=compiled.legacy_prompt_hash
            )
            s.lint_report_json = lint
            if s.id in busy_shot_ids:
                # A queued/running/paused task owns the generation state; the queue and
                # its guards re-check lint before dispatch.
                continue
            if any(i.code == "BLOCKED_REFERENCE" for i in compiled.lint_issues):
                s.generation_state = ShotGenerationState.BLOCKED_REFERENCE
            elif (
                s.generation_state == ShotGenerationState.BLOCKED_UPSTREAM_FRAME
                and not (s.continuity_mode == "frame_chain" and s.previous_shot_id)
            ):
                # The shot no longer waits on an upstream frame (continuity changed).
                s.generation_state = (
                    ShotGenerationState.SUCCEEDED
                    if s.selected_take_id
                    else ShotGenerationState.NOT_STARTED
                )
            elif (
                s.generation_state == ShotGenerationState.BLOCKED_REFERENCE
                and not compiled.has_blockers
            ):
                # Only unblock once no linter blocker remains; restore SUCCEEDED when the
                # shot still has a selected take instead of discarding finished work.
                s.generation_state = (
                    ShotGenerationState.SUCCEEDED
                    if s.selected_take_id
                    else ShotGenerationState.NOT_STARTED
                )

        if dry_run_overrides is not None:
            return dry_run_lint
        return (list(shots), prompt_hashes)

    # --- script import --------------------------------------------------------------

    async def import_script(
        self,
        project_id: str,
        *,
        raw_content: str,
        source_format: str,
        auto_apply_proposal: bool,
        replace_existing: bool,
        keep_story_bible: bool = False,
    ) -> ScriptImportResult:
        """Import a script; ``keep_story_bible`` keeps the project's Story Bible (a new episode).

        With ``keep_story_bible`` a MuseFlow v2 script may use the existing character, set and
        prop codes and style without defining them; applying it replaces only scenes and shots,
        and entries the script does define update the existing ones (their reference images stay).
        """
        proj = await self.require_project(project_id)
        inherited = await self._inherited_bible(project_id) if keep_story_bible else None
        try:
            # CPU-bound parsing must not block the event loop.
            proposal = await asyncio.to_thread(
                ScriptAnalyzerService.analyze_script,
                raw_content,
                default_style=proj.style_preset,
                frame=(proj.aspect_ratio, proj.fps),
                inherited=inherited,
            )
        except ScriptParseError as exc:
            raise script_error(exc) from exc

        if auto_apply_proposal:
            await self._guard_destructive_reimport(project_id, replace_existing, keep_story_bible)

        try:
            await self._lock_project(project_id)
            if auto_apply_proposal:
                # Enqueue serialises on the shot row, not the project row: lock every shot
                # of the project, then re-check under those locks so a task created after
                # the early guard above is either seen here or cannot be inserted.
                await self.repository.session.execute(
                    select(ShotRecord.id)
                    .where(ShotRecord.project_id == project_id)
                    .with_for_update()
                )
                try:
                    await self._guard_destructive_reimport(project_id, replace_existing, keep_story_bible)
                except ApplicationError:
                    await self.repository.session.rollback()
                    raise
            max_version = (
                await self.repository.session.execute(
                    select(func.max(ScriptRevision.version_number)).where(
                        ScriptRevision.project_id == project_id
                    )
                )
            ).scalar_one()
            script_rev = ScriptRevision(
                id=f"scr_{uuid.uuid4().hex[:10]}",
                project_id=project_id,
                version_number=int(max_version or 0) + 1,
                source_format=source_format,
                raw_content=raw_content,  # Giữ nguyên vẹn 100% kịch bản gốc
                structured_proposal_json={
                    "characters": proposal.characters,
                    "locations": proposal.locations,
                    "style": proposal.style,
                    "scenes": proposal.scenes,
                    "shots": proposal.shots,
                    "warnings": proposal.warnings,
                },
                diff_summary=proposal.diff_summary,
                is_approved=auto_apply_proposal,
            )
            self.repository.stage_pipeline_entity(script_rev)

            generated = 0
            if auto_apply_proposal:
                await self._replace_pipeline_records(project_id, replace_existing, keep_story_bible)
                generated = await self._stage_proposal(project_id, proj, proposal, keep_story_bible)
                await self.repository.session.flush()
                await self.recompile_project_shots(project_id, commit=False)
            await self.repository.commit_pipeline_changes()
        except IntegrityError as exc:
            await self.repository.session.rollback()
            raise ApplicationError(
                409,
                "The script was modified concurrently; retry the import.",
                category="conflict",
                retryable=True,
            ) from exc
        return ScriptImportResult(
            revision=script_rev, proposal=proposal, generated_shots=generated
        )

    async def list_script_revisions(self, project_id: str) -> list[ScriptRevision]:
        await self.require_project(project_id)
        return await self.repository.list_script_revisions(project_id)

    async def apply_script_revision(
        self,
        project_id: str,
        revision_id: str,
        *,
        replace_existing: bool,
        keep_story_bible: bool = False,
    ) -> ScriptImportResult:
        proj = await self.require_project(project_id)
        revision = await self.repository.get_script_revision(revision_id)
        if revision is None or revision.project_id != project_id:
            raise ApplicationError(404, "Script revision không tồn tại.")
        inherited = await self._inherited_bible(project_id) if keep_story_bible else None
        try:
            proposal = await asyncio.to_thread(
                ScriptAnalyzerService.analyze_script,
                revision.raw_content,
                default_style=proj.style_preset,
                frame=(proj.aspect_ratio, proj.fps),
                inherited=inherited,
            )
        except ScriptParseError as exc:
            raise script_error(exc) from exc

        await self._guard_destructive_reimport(project_id, replace_existing, keep_story_bible)
        await self._lock_project(project_id)
        await self.repository.session.execute(
            select(ShotRecord.id)
            .where(ShotRecord.project_id == project_id)
            .with_for_update()
        )
        try:
            await self._guard_destructive_reimport(project_id, replace_existing, keep_story_bible)
        except ApplicationError:
            await self.repository.session.rollback()
            raise

        revision.is_approved = True
        await self._replace_pipeline_records(project_id, replace_existing, keep_story_bible)
        generated = await self._stage_proposal(project_id, proj, proposal, keep_story_bible)
        await self.repository.session.flush()
        await self.recompile_project_shots(project_id, commit=False)
        await self.repository.commit_pipeline_changes()
        return ScriptImportResult(
            revision=revision, proposal=proposal, generated_shots=generated
        )

    async def _inherited_bible(self, project_id: str) -> InheritedBible:
        return InheritedBible.from_entries(await self.repository.list_story_bible_entries(project_id))

    async def _guard_destructive_reimport(
        self, project_id: str, replace_existing: bool, keep_story_bible: bool = False
    ) -> None:
        if await self.active_task_shot_ids(project_id):
            raise ApplicationError(
                409,
                "Project has queued/running/paused generation tasks; cancel or finish them "
                "before re-applying a script.",
            )
        if not replace_existing:
            if await self.count_project_takes(project_id):
                raise ApplicationError(
                    409,
                    "Re-applying a script would delete every existing shot together with its "
                    "generated takes. Retry with replace_existing=true to confirm.",
                )
            if await self.repository.has_project_pipeline_records(
                project_id, include_story_bible=not keep_story_bible
            ):
                raise ApplicationError(
                    409,
                    "Re-applying a script would replace existing pipeline data (Story Bible and shots). "
                    "Retry with replace_existing=true to confirm.",
                )

    async def _replace_pipeline_records(
        self, project_id: str, replace_existing: bool, keep_story_bible: bool = False
    ) -> None:
        session = self.repository.session
        if replace_existing:
            # PostgreSQL cascades these from shots; delete explicitly so every backend
            # ends in the same state. Active tasks were refused above.
            task_ids = select(GenerationTaskRecord.id).where(
                GenerationTaskRecord.project_id == project_id
            )
            await session.execute(
                delete(ShotTakeRecord).where(ShotTakeRecord.project_id == project_id)
            )
            await session.execute(
                delete(GenerationDispatchLeaseRecord).where(
                    GenerationDispatchLeaseRecord.task_id.in_(task_ids)
                )
            )
            await session.execute(
                delete(GenerationTaskRecord).where(
                    GenerationTaskRecord.project_id == project_id
                )
            )
        await self.repository.delete_project_pipeline_records(
            project_id, keep_story_bible=keep_story_bible
        )

    async def _stage_proposal(
        self, project_id: str, proj: Project, proposal: ParsedScriptProposal,
        keep_story_bible: bool = False,
    ) -> int:
        stage = self.repository.stage_pipeline_entity
        # With a kept Story Bible, an entry the script defines again is updated in place: its id,
        # reference images and reference lock stay (the images belong to the series).
        kept = (
            {e.code_name: e for e in await self.repository.list_story_bible_entries(project_id)}
            if keep_story_bible else {}
        )
        style_data = proposal.style
        if style_data and style_data["code_name"] in kept:
            existing = kept[style_data["code_name"]]
            existing.display_name = style_data["display_name"]
            existing.immutable_traits = style_data["immutable_traits"]
            existing.mutable_attributes = style_data["mutable_attributes"]
        elif style_data:
            stage(
                StoryBibleEntry(
                    id=f"bib_{uuid.uuid4().hex[:8]}",
                    project_id=project_id,
                    entry_type="style",
                    code_name=style_data["code_name"],
                    display_name=style_data["display_name"],
                    immutable_traits=style_data["immutable_traits"],
                    mutable_attributes=style_data["mutable_attributes"],
                )
            )
        for entry_type, rows in (
            ("character", proposal.characters),
            ("location", proposal.locations),
            ("prop", proposal.props),
        ):
            for row in rows:
                references = list(row.get("reference_asset_ids") or [])
                if references:
                    await self.validate_project_asset_references(project_id, references)
                existing = kept.get(row["code_name"])
                if existing is not None and existing.entry_type == entry_type:
                    existing.display_name = row["display_name"]
                    existing.immutable_traits = row["immutable_traits"]
                    existing.mutable_attributes = carry_set(existing.mutable_attributes, row["mutable_attributes"])
                    if references:
                        existing.reference_asset_ids = references
                    existing.requires_reference_lock = existing.requires_reference_lock or bool(
                        row.get("requires_reference_lock")
                    )
                    continue
                stage(
                    StoryBibleEntry(
                        id=f"bib_{uuid.uuid4().hex[:8]}",
                        project_id=project_id,
                        entry_type=entry_type,
                        code_name=row["code_name"],
                        display_name=row["display_name"],
                        immutable_traits=row["immutable_traits"],
                        mutable_attributes=row["mutable_attributes"],
                        reference_asset_ids=references,
                        requires_reference_lock=bool(row.get("requires_reference_lock")),
                    )
                )

        scene_id_by_idx: dict[int, str] = {}
        for sc in proposal.scenes:
            sc_id = f"scn_{uuid.uuid4().hex[:8]}"
            scene_id_by_idx[sc["scene_index"]] = sc_id
            stage(
                SceneRecord(
                    id=sc_id,
                    project_id=project_id,
                    scene_index=sc["scene_index"],
                    title=sc["title"][:255],
                    location_code=sc["location_code"],
                    time_of_day=sc["time_of_day"],
                    lighting_mood=sc["lighting_mood"],
                    summary=sc["summary"],
                )
            )

        # No relationship(): insert scenes before the shots that reference them.
        await self.repository.flush_changes()

        created: list[ShotRecord] = []
        for sh in proposal.shots:
            sc_id = scene_id_by_idx[sh["scene_index"]]
            continuity_mode = sh.get("continuity_mode", "standard")
            # A v2 "nối tiếp" shot chains to the previous shot even across a scene cut.
            if created and (created[-1].scene_id == sc_id or continuity_mode == "frame_chain"):
                prev = created[-1]
            else:
                prev = None
            new_shot = ShotRecord(
                id=f"sht_{uuid.uuid4().hex[:8]}",
                project_id=project_id,
                scene_id=sc_id,
                previous_shot_id=prev.id if prev else None,
                sequence_index=sh["sequence_index"],
                title=sh["title"][:255],
                story_beat=sh["story_beat"],
                subject_codes=sh["subject_codes"],
                location_code=sh["location_code"],
                shot_size=sh["shot_size"],
                camera_angle=sh["camera_angle"],
                camera_motion=sh["camera_motion"],
                composition=sh["composition"],
                action=sh["action"],
                action_start=sh["action_start"],
                action_end=sh["action_end"],
                dialogue=sh["dialogue"],
                continuity_notes=sh["continuity_notes"],
                continuity_mode=continuity_mode,
                duration_seconds=sh["duration_seconds"],
                aspect_ratio=proj.aspect_ratio,
                prop_codes=list(sh.get("prop_codes") or []),
                shot_negative_prompt=sh.get("shot_negative_prompt", ""),
                audio_notes=sh.get("audio_notes", ""),
                emotion=sh.get("emotion", ""),
                lighting=sh.get("lighting", ""),
                continuity_state=sh.get("continuity_state", ""),
                screen_direction=sh.get("screen_direction", ""),
                first_frame_prompt=sh.get("first_frame_prompt", ""),
                dialogue_lines=list(sh.get("dialogue_lines") or []),
                outfit_overrides=dict(sh.get("outfit_overrides") or {}),
            )
            if prev is not None:
                prev.next_shot_id = new_shot.id
            created.append(new_shot)
            stage(new_shot)
        return len(created)

    async def validate_script(self, project_id: str, raw_content: str) -> dict[str, Any]:
        """Analyze a script without saving anything: v2 issues by line, or the lenient warnings."""
        proj = await self.require_project(project_id)
        frame = (proj.aspect_ratio, proj.fps)
        if is_v2(raw_content):
            result = await asyncio.to_thread(analyze_v2, raw_content, frame)
            return {
                "format": "museflow_v2",
                "valid": not result.errors,
                "issues": [issue.as_dict() for issue in result.issues],
                "detected_characters": len(result.characters),
                "detected_locations": len(result.locations),
                "detected_scenes": len(result.scenes),
                "detected_shots": len(result.shots),
            }
        try:
            proposal = await asyncio.to_thread(
                ScriptAnalyzerService.analyze_script, raw_content, default_style=proj.style_preset, frame=frame
            )
        except ScriptParseError as exc:
            raise script_error(exc) from exc
        return {
            "format": "museflow_v1",
            "valid": True,
            "issues": [
                {"code": "ANALYZER_WARNING", "level": "warning", "line": None, "shot": None, "message": warning}
                for warning in proposal.warnings
            ],
            "detected_characters": len(proposal.characters),
            "detected_locations": len(proposal.locations),
            "detected_scenes": len(proposal.scenes),
            "detected_shots": len(proposal.shots),
        }

    # --- story bible ----------------------------------------------------------------

    async def upsert_bible_entry(
        self, project_id: str, values: dict[str, Any]
    ) -> StoryBibleEntry:
        """Create or update one entry by (project_id, code_name) and recompile atomically.

        A concurrent create of the same code_name loses on the unique constraint; the
        operation is then retried once as an update.
        """
        for attempt in range(2):
            await self.require_project(project_id)
            await self.validate_project_asset_references(
                project_id, values.get("reference_asset_ids")
            )
            existing = await self.repository.get_story_bible_entry(
                project_id, values["code_name"]
            )
            _guard_dna_v2(existing, values)
            _guard_set_design(existing, values)
            if existing is not None:
                if existing.entry_type != values["entry_type"]:
                    raise ApplicationError(
                        409,
                        f"code_name '{values['code_name']}' already belongs to a "
                        f"'{existing.entry_type}' entry.",
                    )
                existing.display_name = values["display_name"]
                existing.immutable_traits = values["immutable_traits"]
                existing.mutable_attributes = carry_set(existing.mutable_attributes, values["mutable_attributes"])
                existing.reference_asset_ids = values["reference_asset_ids"]
                existing.requires_reference_lock = values["requires_reference_lock"]
                entry = existing
            else:
                entry = StoryBibleEntry(
                    id=f"bib_{uuid.uuid4().hex[:8]}",
                    project_id=project_id,
                    entry_type=values["entry_type"],
                    code_name=values["code_name"],
                    display_name=values["display_name"],
                    immutable_traits=values["immutable_traits"],
                    mutable_attributes=values["mutable_attributes"],
                    reference_asset_ids=values["reference_asset_ids"],
                    requires_reference_lock=values["requires_reference_lock"],
                )
                self.repository.stage_pipeline_entity(entry)
            try:
                await self.repository.session.flush()
                await self.recompile_project_shots(project_id, commit=False)
                await self.repository.commit_pipeline_changes()
                return entry
            except IntegrityError as exc:
                await self.repository.session.rollback()
                if attempt == 1:
                    raise ApplicationError(
                        409,
                        "Story Bible entry was modified concurrently; retry.",
                        category="conflict",
                        retryable=True,
                    ) from exc
        raise AssertionError("unreachable")  # pragma: no cover

    # --- shot review ----------------------------------------------------------------

    async def update_shot(
        self, project_id: str, shot_id: str, updates: dict[str, Any]
    ) -> ShotRecord:
        repo = self.repository
        shot = await repo.get_shot(shot_id)
        if not shot or shot.project_id != project_id:
            raise ApplicationError(404, "Không tìm thấy Shot trong dự án.")

        nullable_fields = {"previous_shot_id", "first_frame_asset_id", "shot_state", "set_camera_id"}
        invalid_null_fields = [
            k for k, v in updates.items() if v is None and k not in nullable_fields
        ]
        if invalid_null_fields:
            raise ApplicationError(
                422, f"Trường '{invalid_null_fields[0]}' không được phép là null."
            )

        new_prev: ShotRecord | None = None
        old_prev_id = shot.previous_shot_id
        relink = (
            "previous_shot_id" in updates and updates["previous_shot_id"] != old_prev_id
        )
        if relink and updates["previous_shot_id"] is not None:
            new_prev = await self._validate_new_predecessor(
                shot, updates["previous_shot_id"]
            )
        if updates.get("reference_asset_ids") is not None:
            await self.validate_project_asset_references(
                project_id, updates["reference_asset_ids"]
            )
        sent_state = updates.get("shot_state")
        if (
            "set_camera_id" in updates or "location_code" in updates
            or (isinstance(sent_state, dict) and sent_state.get("set_camera"))
        ):
            updates = await self._with_set_camera(project_id, shot, updates)
        if "shot_state" in updates:
            updates = {**updates, "shot_state": await self._valid_shot_state(project_id, shot, updates)}
        elif isinstance(shot.shot_state, dict) and ("reference_asset_ids" in updates or "subject_codes" in updates):
            pruned = pruned_shot_state(
                shot.shot_state,
                cast=updates.get("subject_codes", shot.subject_codes) or [],
                reference_asset_ids=updates.get("reference_asset_ids", shot.reference_asset_ids) or [],
            )
            if pruned != shot.shot_state:
                updates = {**updates, "shot_state": pruned}
        if updates.get("first_frame_asset_id") is not None:
            ff_asset = await repo.get_asset(updates["first_frame_asset_id"])
            if not ff_asset or ff_asset.project_id != project_id:
                raise ApplicationError(
                    422, "first_frame_asset_id không thuộc dự án này."
                )

        # C1: first_frame_asset_id is only a conditioning input. Changing the continuity
        # source invalidates it unless the operator sets a new one in the same request.
        continuity_changed = relink or (
            "continuity_mode" in updates
            and updates["continuity_mode"] != shot.continuity_mode
        )
        if continuity_changed and "first_frame_asset_id" not in updates:
            updates = {**updates, "first_frame_asset_id": None}

        # Reject approval on a dry-run compile BEFORE any field is assigned or committed.
        would_be_state = updates.get("approval_state", shot.approval_state)
        if would_be_state == ShotApprovalState.APPROVED:
            lint = await self.dry_run_shot_lint(project_id, shot_id, updates)
            blockers = [i for i in lint if i.get("severity") == "blocker"]
            if blockers:
                raise ApplicationError(
                    422,
                    f"Không thể Approve Shot khi còn lỗi Blocker: {blockers[0]['code']} - {blockers[0]['message']}",
                )

        if relink:
            if old_prev_id is not None:
                old_prev = await repo.get_shot(old_prev_id)
                if old_prev is not None and old_prev.next_shot_id == shot.id:
                    old_prev.next_shot_id = None
            if new_prev is not None:
                new_prev.next_shot_id = shot.id

        if updates.get("is_scene_master"):
            # One master frame per scene.
            for other in await repo.list_project_shots(project_id) or []:
                if other.scene_id == shot.scene_id and other.id != shot.id and other.is_scene_master:
                    other.is_scene_master = False

        for field_name, val in updates.items():
            setattr(shot, field_name, val)

        await repo.session.flush()
        await self.recompile_project_shots(project_id, commit=False)
        await repo.commit_pipeline_changes()
        await repo.refresh_pipeline_entity(shot)
        return shot

    async def _with_set_camera(
        self, project_id: str, shot: ShotRecord, updates: dict[str, Any]
    ) -> dict[str, Any]:
        """``updates`` with ``set_camera_id`` folded into the shot state (services/set_design.py).

        The camera must belong to the set of the shot's location; a shot moved to another location
        loses a camera of the old one.
        """
        updates = dict(updates)
        state = dict(updates["shot_state"] or {}) if "shot_state" in updates else dict(shot.shot_state or {})
        location_code = updates.get("location_code", shot.location_code) or ""
        entry = await self.repository.get_story_bible_entry(project_id, location_code) if location_code else None
        design = stored_set(entry.mutable_attributes) if entry is not None and entry.entry_type == "location" else None
        if "set_camera_id" in updates:
            camera_id = updates.pop("set_camera_id")
            if camera_id and find_camera(design, camera_id) is None:
                raise ApplicationError(
                    422, f"Máy quay '{camera_id}' không thuộc bối cảnh của shot.",
                    category="shot_state_invalid", retryable=False,
                )
            if camera_id:
                state["set_camera"] = camera_id
            else:
                state.pop("set_camera", None)
        elif state.get("set_camera") and find_camera(design, state["set_camera"]) is None:
            if "shot_state" in updates:
                # The operator sent this camera: say so instead of dropping it.
                raise ApplicationError(
                    422, f"Máy quay '{state['set_camera']}' không thuộc bối cảnh của shot.",
                    category="shot_state_invalid", retryable=False,
                )
            state.pop("set_camera", None)
        else:
            return updates
        return {**updates, "shot_state": state or None}

    # --- shot state and scene entry state (docs/CHARACTER_DNA_SPEC.md 8, step 1B) ------

    async def _prop_errors(
        self, project_id: str, *, overrides: dict[str, dict[str, Any]] | None = None,
        scene_overrides: dict[str, dict[str, Any] | None] | None = None,
    ) -> None:
        """Reject a write whose prop states break the instance rules (an invalid replacement …).

        Only errors the write itself introduces count, so an earlier inconsistency never blocks an
        unrelated edit; clearing a state is checked too (it can orphan a later replacement).
        """
        repo = self.repository
        entries = await repo.list_story_bible_entries(project_id)
        scenes = await repo.list_project_scenes(project_id)
        shots = await repo.list_project_shots(project_id) or []
        before = set(project_timeline(scenes, shots, entries).errors)
        after = project_timeline(scenes, shots, entries, overrides=overrides, scene_overrides=scene_overrides).errors
        new = [error for error in after if error not in before]
        if new:
            raise ApplicationError(422, new[0], category="prop_state_invalid", retryable=False)

    async def _valid_shot_state(
        self, project_id: str, shot: ShotRecord, updates: dict[str, Any]
    ) -> dict[str, Any] | None:
        """The shot state of an update, validated against its shot; None for an empty one."""
        raw = updates["shot_state"]
        if not raw:
            await self._prop_errors(project_id, overrides={shot.id: {"shot_state": None}})
            return None
        try:
            state = parse_shot_state(raw)
        except ValidationError as exc:
            raise ApplicationError(422, f"shot_state không hợp lệ: {exc.errors()[0]['msg']}",
                                   category="shot_state_invalid", retryable=False) from exc
        if state == ShotState():
            await self._prop_errors(project_id, overrides={shot.id: {"shot_state": None}})
            return None
        entries = await self.repository.list_story_bible_entries(project_id)
        outfits, expressions = outfit_and_expression_ids(entries)
        try:
            check_shot_state(
                state,
                cast=list(updates.get("subject_codes", shot.subject_codes) or []),
                camera_angle=shot.camera_angle,
                reference_asset_ids=list(updates.get("reference_asset_ids", shot.reference_asset_ids) or []),
                outfit_ids=outfits,
                expression_ids=expressions,
                characters=[e.code_name for e in entries if e.entry_type == "character"],
            )
        except ShotStateError as exc:
            raise ApplicationError(422, f"shot_state: {exc}", category="shot_state_invalid", retryable=False) from exc
        stored = state.model_dump(mode="json", exclude_none=True)
        await self._prop_errors(project_id, overrides={shot.id: {"shot_state": stored}})
        return stored

    async def list_scenes(self, project_id: str) -> tuple[list[SceneRecord], Timeline]:
        """The project's scenes and the prop timeline (each scene's effective link and its lint)."""
        await self.require_project(project_id)
        repo = self.repository
        scenes = await repo.list_project_scenes(project_id)
        entries = await repo.list_story_bible_entries(project_id)
        timeline = project_timeline(scenes, await repo.list_project_shots(project_id) or [], entries)
        return scenes, timeline

    async def update_scene_entry_state(
        self, project_id: str, scene_id: str, entry_state: dict[str, Any] | None
    ) -> SceneRecord:
        """Set how a scene starts (spec 8.2); None returns it to the default link."""
        repo = self.repository
        scene = await repo.get_scene(scene_id)
        if scene is None or scene.project_id != project_id:
            raise ApplicationError(404, "Không tìm thấy Scene trong dự án.")
        stored: dict[str, Any] | None = None
        if entry_state:
            try:
                state = SceneEntryState.model_validate(entry_state)
            except ValidationError as exc:
                raise ApplicationError(422, f"entry_state không hợp lệ: {exc.errors()[0]['msg']}",
                                       category="entry_state_invalid", retryable=False) from exc
            scenes = await repo.list_project_scenes(project_id)
            first = bool(scenes) and scenes[0].id == scene_id
            if first and state.link != "story_start":
                raise ApplicationError(422, "Cảnh đầu tiên của dự án bắt đầu câu chuyện: link phải là story_start.",
                                       category="entry_state_invalid", retryable=False)
            if not first and state.link == "story_start":
                raise ApplicationError(422, "Chỉ cảnh đầu tiên của dự án có link story_start.",
                                       category="entry_state_invalid", retryable=False)
            entries = await repo.list_story_bible_entries(project_id)
            try:
                check_props(state.props, [e.code_name for e in entries if e.entry_type == "character"])
            except ShotStateError as exc:
                raise ApplicationError(422, f"entry_state: {exc}", category="entry_state_invalid", retryable=False) from exc
            outfits, _expressions = outfit_and_expression_ids(entries)
            for code, outfit_id in state.outfits.items():
                known = outfits.get(code)
                if known is None or outfit_id not in known:
                    raise ApplicationError(422, f"entry_state: '{code}' không có trang phục '{outfit_id}' (cần DNA v2).",
                                           category="entry_state_invalid", retryable=False)
            stored = state.model_dump(mode="json", exclude_none=True)
        await self._prop_errors(project_id, scene_overrides={scene_id: stored})
        scene.entry_state = stored
        await repo.session.flush()
        await self.recompile_project_shots(project_id, commit=False)
        await repo.commit_pipeline_changes()
        await repo.refresh_pipeline_entity(scene)
        return scene

    async def shot_state_view(self, project_id: str, shot_id: str) -> tuple[ShotRecord, ShotContext]:
        """A shot's stored and effective state, as its prompts and checks use it."""
        repo = self.repository
        shot = await repo.get_shot(shot_id)
        if shot is None or shot.project_id != project_id:
            raise ApplicationError(404, "Không tìm thấy Shot trong dự án.")
        entries = {e.code_name: e for e in await repo.list_story_bible_entries(project_id)}
        _continuity, direction = await scene_carried(repo, shot)
        characters = [(c, e.display_name) for c, e in entries.items() if e.entry_type == "character"]
        cast = [(c, n) for c, n in characters if c in (shot.subject_codes or [])]
        context, _profiles, _names = await load_shot_context(repo, shot, entries, for_cast(direction, cast, characters))
        return shot, context

    async def _validate_new_predecessor(
        self, shot: ShotRecord, prev_id: str
    ) -> ShotRecord:
        repo = self.repository
        if prev_id == shot.id:
            raise ApplicationError(
                422, "Shot không thể trỏ previous_shot_id vào chính nó."
            )
        prev_shot = await repo.get_shot(prev_id)
        if not prev_shot or prev_shot.project_id != shot.project_id:
            raise ApplicationError(422, "previous_shot_id không thuộc dự án này.")
        # Walk the predecessor chain: linking to any shot that (transitively) points back
        # to this shot would create a continuity cycle.
        visited: set[str] = set()
        cursor: ShotRecord | None = prev_shot
        while cursor is not None and cursor.previous_shot_id is not None:
            if cursor.previous_shot_id == shot.id:
                raise ApplicationError(
                    422, "previous_shot_id tạo thành vòng lặp continuity giữa các Shot."
                )
            if cursor.previous_shot_id in visited:
                break
            visited.add(cursor.previous_shot_id)
            cursor = await repo.get_shot(cursor.previous_shot_id)
        if prev_shot.scene_id != shot.scene_id:
            raise ApplicationError(
                422, "previous_shot_id phải thuộc cùng Scene với Shot này."
            )
        if prev_shot.next_shot_id is not None and prev_shot.next_shot_id != shot.id:
            successor = await repo.get_shot(prev_shot.next_shot_id)
            # A stale next_shot_id (successor gone or relinked) may be overwritten.
            if successor is not None and successor.previous_shot_id == prev_shot.id:
                raise ApplicationError(
                    409,
                    f"Shot '{prev_shot.id}' đã có shot kế tiếp '{successor.id}'; gỡ liên kết đó trước.",
                )
        return prev_shot
