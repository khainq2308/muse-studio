"""Workflow node executors (M3 real execution).

Every catalog node type maps to one executor with an explicit kind:

* ``real``: produces verified project data or provider/media work through the same use
  cases as the HTTP routes (batch launch, timeline assemble, export launch). The use cases
  are injected through :class:`ExecutionContext` by the application layer, so this module
  never imports ``application`` (dependency direction api -> application -> services).
* ``gate``: ``ManualApproval``; the runner pauses the run until an operator approves.
* ``simulated``: no production executor exists. The output is labelled
  ``status: simulated`` / ``execution_kind: simulation`` / ``placeholder: true`` and never
  satisfies a real node (``upstream_simulated``) or a real node's cache lookup.

An executor never raises for an expected failure: it returns a FAILED :class:`NodeOutcome`
with an error category. Use cases signal expected failures with
:class:`NodeExecutionError` (the application layer converts its own errors to it).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal, TypeVar

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from muse_orchestrator.core.config import SecretRedactor
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import (
    ExportJobState,
    GenerationTaskRecord,
    QueueTaskState,
    ShotRecord,
)
from muse_orchestrator.services.script_parser import ScriptAnalyzerService, ScriptParseError
from muse_orchestrator.services.workflow_engine import NODE_CATALOG, WorkflowNodeDef

ExecutorKind = Literal["real", "gate", "simulated"]
OutcomeState = Literal["succeeded", "running", "failed"]

# Owner decision: one workflow run never generates more than this many shots.
WORKFLOW_MAX_SHOTS_PER_RUN = 50

SIMULATION_REASON = "No production node executor is registered for this node type."
UPSTREAM_SIMULATED = "upstream_simulated"
INVALID_NODE_CONFIG = "invalid_node_config"
MISSING_UPSTREAM_OUTPUT = "missing_upstream_output"

# Execution kinds stored in ``output_refs.execution_kind``.
KIND_SIMULATION = "simulation"
KIND_DETERMINISTIC = "deterministic"
KIND_APPROVAL = "approval"
KIND_PROVIDER_TASK = "provider_task"
KIND_PROVIDER_ARTIFACT = "provider_artifact"
KIND_TIMELINE = "timeline"
KIND_EXPORT = "export"

_TERMINAL_TASK_STATES = frozenset(
    {QueueTaskState.SUCCEEDED, QueueTaskState.FAILED, QueueTaskState.CANCELED, QueueTaskState.POLL_TIMEOUT}
)
_MAX_ERROR_CHARS = 500


class NodeExecutionError(Exception):
    """Expected failure of a use case called by an executor (category kept verbatim)."""

    def __init__(self, category: str, message: str, *, status_code: int = 422) -> None:
        super().__init__(message)
        self.category = category
        self.message = message
        self.status_code = status_code


@dataclass
class NodeOutcome:
    state: OutcomeState
    output: dict[str, Any] = field(default_factory=dict)
    logs: list[str] = field(default_factory=list)
    error_category: str | None = None
    error_message: str | None = None
    # Committed work the runner publishes to the scheduler after its own commit.
    generation_tasks: list[GenerationTaskRecord] = field(default_factory=list)
    export_ids: list[str] = field(default_factory=list)


def failed(category: str, message: str, output: dict[str, Any] | None = None) -> NodeOutcome:
    text = SecretRedactor.redact_text(message)[:_MAX_ERROR_CHARS]
    return NodeOutcome(
        state="failed",
        output={**(output or {}), "status": "failed", "error_category": category},
        logs=[f"Failed ({category}): {text}"],
        error_category=category,
        error_message=text,
    )


@dataclass
class ExecutionContext:
    """Per-run dependencies injected by the application runner."""

    project_id: str
    run_id: str
    run_started_at: datetime | None
    repository: StudioRepository
    # Use cases (raise NodeExecutionError for expected failures).
    launch_batch: Callable[..., Awaitable[dict[str, Any]]]
    recompile_prompts: Callable[[str], Awaitable[tuple[list[ShotRecord], dict[str, str]]]]
    assemble_timeline: Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]
    launch_export: Callable[..., Awaitable[str]]


# --- content hashes shared by cache keys and executor outputs -----------------------------


def sha256_json(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")
    ).hexdigest()


_SHOT_AUTHORING_FIELDS = (
    "id", "scene_id", "sequence_index", "title", "story_beat", "subject_codes", "location_code",
    "prop_codes", "shot_size", "camera_angle", "camera_motion", "composition", "action",
    "action_start", "action_end", "dialogue", "continuity_notes", "continuity_mode",
    "duration_seconds", "aspect_ratio", "requires_reference_lock", "reference_asset_ids",
    "previous_shot_id",
)
_SCENE_FIELDS = ("id", "scene_index", "title", "location_code", "time_of_day", "lighting_mood", "summary")


@dataclass
class ProjectSnapshot:
    """Applied project state read by the script/bible/breakdown/prompt executors."""

    latest_revision: Any | None
    revisions: list[Any]
    bible: list[dict[str, Any]]
    scenes: list[dict[str, Any]]
    shots: list[dict[str, Any]]
    style_preset: str
    aspect_ratio: str

    @property
    def script_hash(self) -> str:
        rev = self.latest_revision
        return hashlib.sha256(rev.raw_content.encode("utf-8")).hexdigest() if rev else ""

    @property
    def script_marker(self) -> dict[str, Any]:
        rev = self.latest_revision
        return {
            "script": self.script_hash,
            "revision_id": rev.id if rev else None,
            "applied": bool(rev.is_approved) if rev else False,
        }

    @property
    def bible_hash(self) -> str:
        return sha256_json(self.bible)

    @property
    def scenes_hash(self) -> str:
        return sha256_json(self.scenes)

    @property
    def shots_hash(self) -> str:
        return sha256_json(self.shots)

    @property
    def prompt_inputs_hash(self) -> str:
        return sha256_json(
            {
                "bible": self.bible_hash,
                "scenes": self.scenes_hash,
                "shots": self.shots_hash,
                "style": self.style_preset,
                "aspect": self.aspect_ratio,
            }
        )


async def load_project_snapshot(repository: StudioRepository, project_id: str) -> ProjectSnapshot:
    project = await repository.get_project(project_id)
    revisions = await repository.list_script_revisions(project_id)
    latest = max(revisions, key=lambda rev: rev.version_number, default=None)
    bible = sorted(
        (
            {
                "code_name": entry.code_name,
                "entry_type": entry.entry_type,
                "display_name": entry.display_name,
                "immutable_traits": entry.immutable_traits,
                "mutable_attributes": entry.mutable_attributes,
                "reference_asset_ids": entry.reference_asset_ids,
                "requires_reference_lock": entry.requires_reference_lock,
            }
            for entry in await repository.list_story_bible_entries(project_id)
        ),
        key=lambda item: (item["entry_type"], item["code_name"]),
    )
    scenes = [
        {name: getattr(scene, name) for name in _SCENE_FIELDS}
        for scene in await repository.list_project_scenes(project_id)
    ]
    shots = [
        {name: getattr(shot, name) for name in _SHOT_AUTHORING_FIELDS}
        for shot in (await repository.list_project_shots(project_id) or [])
    ]
    return ProjectSnapshot(
        latest_revision=latest,
        revisions=revisions,
        bible=bible,
        scenes=scenes,
        shots=shots,
        style_preset=project.style_preset if project else "",
        aspect_ratio=project.aspect_ratio if project else "",
    )


async def compute_external_input_hashes(repository: StudioRepository, project_id: str) -> dict[str, str]:
    """Content hashes folded into the cache keys of EXTERNAL_INPUT_NODE_TYPES."""
    snap = await load_project_snapshot(repository, project_id)
    return {
        "ScriptInput": sha256_json(snap.script_marker),
        "StoryBibleBuild": sha256_json({"script": snap.script_marker, "bible": snap.bible_hash}),
        "SceneBreakdown": sha256_json({"scenes": snap.scenes_hash}),
        "ShotBreakdown": sha256_json({"shots": snap.shots_hash}),
        "PromptTemplate": snap.prompt_inputs_hash,
    }


# --- config schemas -----------------------------------------------------------------------


class _Config(BaseModel):
    model_config = ConfigDict(extra="ignore")


class PromptTemplateConfig(_Config):
    enforce_linter: bool = True


class VideoGenerateConfig(_Config):
    connection_id: str = Field(min_length=1, max_length=64)
    model_id: str | None = Field(default=None, min_length=1, max_length=128)
    only_changed: bool = True
    scene_id: str | None = Field(default=None, min_length=1, max_length=64)


class TimelineAssembleConfig(_Config):
    name: str = Field(default="Workflow Cut", min_length=1, max_length=255)
    allow_missing_shots: bool = False
    default_transition: Literal["hard_cut", "cross_dissolve"] = "hard_cut"
    transition_duration_seconds: float = Field(default=0.0, ge=0.0, le=3.0)
    aspect_ratio: Literal["16:9", "9:16", "1:1", "21:9"] | None = None
    fps: int | None = Field(default=None, ge=12, le=60)


class VideoExportConfig(_Config):
    aspect_ratio: Literal["16:9", "9:16", "1:1", "21:9"] | None = None
    fps: int | None = Field(default=None, ge=12, le=60)
    resolution: str | None = Field(default=None, pattern=r"^\d{2,4}x\d{2,4}$")


class ManualApprovalConfig(_Config):
    gate_name: str | None = Field(default=None, max_length=255)


ConfigT = TypeVar("ConfigT", bound=_Config)


def parse_config(model: type[ConfigT], node: WorkflowNodeDef) -> ConfigT:
    """Validate a node config; raises NodeExecutionError(invalid_node_config)."""
    try:
        return model.model_validate(node.config or {})
    except ValidationError as exc:
        fields = ", ".join(sorted({".".join(str(p) for p in err["loc"]) or "config" for err in exc.errors()}))
        raise NodeExecutionError(
            INVALID_NODE_CONFIG, f"Node '{node.node_id}' ({node.node_type}) has an invalid config: {fields}."
        ) from exc


# --- executors ------------------------------------------------------------------------------


class NodeExecutor:
    node_type: str = ""
    kind: ExecutorKind = "simulated"
    spends_quota: bool = False
    # Real nodes whose verified output may be reused from the workflow cache.
    cacheable: bool = False
    accepted_cache_kinds: frozenset[str] = frozenset()
    config_model: type[_Config] | None = None

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        raise NotImplementedError

    async def poll(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, output: dict[str, Any]
    ) -> NodeOutcome:
        return failed("executor_error", f"{node.node_type} does not run asynchronously.", output)

    def config_schema(self) -> dict[str, Any]:
        if self.config_model is None:
            return {"type": "object", "additionalProperties": True}
        return self.config_model.model_json_schema()


class SimulatedExecutor(NodeExecutor):
    kind: ExecutorKind = "simulated"
    cacheable = True
    accepted_cache_kinds = frozenset({KIND_SIMULATION})

    def __init__(self, node_type: str) -> None:
        self.node_type = node_type

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        return NodeOutcome(
            state="succeeded",
            output={
                "node_id": node.node_id,
                "node_type": node.node_type,
                "status": "simulated",
                "execution_kind": KIND_SIMULATION,
                "placeholder": True,
                "reason": SIMULATION_REASON,
            },
            logs=[f"Simulated {node.node_type}; no production executor or media artifact was created."],
        )


class ManualApprovalExecutor(NodeExecutor):
    node_type = "ManualApproval"
    kind: ExecutorKind = "gate"
    config_model = ManualApprovalConfig


class _DeterministicExecutor(NodeExecutor):
    kind: ExecutorKind = "real"
    cacheable = True
    accepted_cache_kinds = frozenset({KIND_DETERMINISTIC})

    @staticmethod
    def verified(output: dict[str, Any], log: str) -> NodeOutcome:
        return NodeOutcome(
            state="succeeded",
            output={**output, "status": "verified", "execution_kind": KIND_DETERMINISTIC},
            logs=[log],
        )


class ScriptInputExecutor(_DeterministicExecutor):
    node_type = "ScriptInput"

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        snap = await load_project_snapshot(ctx.repository, ctx.project_id)
        rev = snap.latest_revision
        if rev is None:
            return failed("missing_script", "The project has no script revision; import a script first.")
        return self.verified(
            {
                "revision_id": rev.id,
                "version_number": rev.version_number,
                "applied": bool(rev.is_approved),
                "content_hash": snap.script_hash,
                "char_count": len(rev.raw_content),
            },
            f"Read script revision v{rev.version_number} ({len(rev.raw_content)} characters).",
        )


class ScriptAnalyzeExecutor(_DeterministicExecutor):
    node_type = "ScriptAnalyze"

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        snap = await load_project_snapshot(ctx.repository, ctx.project_id)
        rev = snap.latest_revision
        if rev is None:
            return failed("missing_script", "The project has no script revision; import a script first.")
        try:
            proposal = await asyncio.to_thread(
                ScriptAnalyzerService.analyze_script, rev.raw_content, default_style=snap.style_preset
            )
        except ScriptParseError as exc:
            return failed("script_parse_error", str(exc))
        return self.verified(
            {
                "revision_id": rev.id,
                "content_hash": snap.script_hash,
                "proposal": {
                    "characters": len(proposal.characters),
                    "locations": len(proposal.locations),
                    "scenes": len(proposal.scenes),
                    "shots": len(proposal.shots),
                    "warnings": len(proposal.warnings),
                },
                "writes": False,
            },
            f"Analyzed revision v{rev.version_number}: {len(proposal.scenes)} scenes, "
            f"{len(proposal.shots)} shots (proposal only, nothing applied).",
        )


def _require_applied(snap: ProjectSnapshot) -> NodeOutcome | None:
    """Applying a script overwrites data, so it stays in the Script stage (owner decision)."""
    rev = snap.latest_revision
    if rev is None:
        return failed("missing_script", "The project has no script revision; import a script first.")
    if not rev.is_approved:
        return failed(
            "script_revision_not_applied",
            f"Script revision v{rev.version_number} is not applied. Review and apply it in the "
            "Script stage; workflows never apply revisions because that overwrites data.",
        )
    return None


class StoryBibleBuildExecutor(_DeterministicExecutor):
    node_type = "StoryBibleBuild"

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        snap = await load_project_snapshot(ctx.repository, ctx.project_id)
        if (problem := _require_applied(snap)) is not None:
            return problem
        if not snap.bible:
            return failed("story_bible_empty", "The applied project has no Story Bible entries.")
        counts: dict[str, int] = {}
        for entry in snap.bible:
            counts[entry["entry_type"]] = counts.get(entry["entry_type"], 0) + 1
        return self.verified(
            {
                "revision_id": snap.latest_revision.id,
                "entry_count": len(snap.bible),
                "counts_by_type": counts,
                "code_names": [entry["code_name"] for entry in snap.bible][:200],
                "content_hash": snap.bible_hash,
            },
            f"Verified applied Story Bible: {len(snap.bible)} entries (not modified).",
        )


class SceneBreakdownExecutor(_DeterministicExecutor):
    node_type = "SceneBreakdown"

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        snap = await load_project_snapshot(ctx.repository, ctx.project_id)
        if (problem := _require_applied(snap)) is not None:
            return problem
        if not snap.scenes:
            return failed("no_scenes", "The applied project has no scenes.")
        return self.verified(
            {
                "scene_count": len(snap.scenes),
                "scene_ids": [scene["id"] for scene in snap.scenes][:500],
                "content_hash": snap.scenes_hash,
            },
            f"Verified {len(snap.scenes)} applied scenes (not modified).",
        )


class ShotBreakdownExecutor(_DeterministicExecutor):
    node_type = "ShotBreakdown"

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        snap = await load_project_snapshot(ctx.repository, ctx.project_id)
        if (problem := _require_applied(snap)) is not None:
            return problem
        if not snap.shots:
            return failed("no_shots", "The applied project has no shots.")
        return self.verified(
            {
                "shot_count": len(snap.shots),
                "shot_ids": [shot["id"] for shot in snap.shots][:500],
                "content_hash": snap.shots_hash,
            },
            f"Verified {len(snap.shots)} applied shots (not modified).",
        )


class PromptTemplateExecutor(_DeterministicExecutor):
    node_type = "PromptTemplate"
    config_model = PromptTemplateConfig

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        try:
            config = parse_config(PromptTemplateConfig, node)
            shots, hashes = await ctx.recompile_prompts(ctx.project_id)
        except NodeExecutionError as exc:
            return failed(exc.category, exc.message)
        if not shots:
            return failed("no_shots", "The applied project has no shots to compile.")
        blockers: list[dict[str, str]] = []
        warnings = 0
        for shot in shots:
            for issue in shot.lint_report_json or []:
                if issue.get("severity") == "blocker":
                    blockers.append({"shot_id": shot.id, "code": str(issue.get("code", ""))})
                elif issue.get("severity") == "warning":
                    warnings += 1
        output = {
            "shot_count": len(shots),
            "prompt_hashes": dict(list(hashes.items())[:500]),
            "content_hash": sha256_json(hashes),
            "blocker_count": len(blockers),
            "warning_count": warnings,
            "blockers": blockers[:50],
        }
        if blockers and config.enforce_linter:
            return failed(
                "lint_blocked",
                f"{len(blockers)} linter blocker(s) in {len({b['shot_id'] for b in blockers})} shot(s); "
                "fix them on the Shot Board or set enforce_linter=false.",
                output,
            )
        return self.verified(output, f"Recompiled {len(shots)} prompts ({len(blockers)} blockers, {warnings} warnings).")


class VideoGenerateExecutor(NodeExecutor):
    node_type = "VideoGenerate"
    kind: ExecutorKind = "real"
    spends_quota = True
    config_model = VideoGenerateConfig

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        try:
            config = parse_config(VideoGenerateConfig, node)
            result = await ctx.launch_batch(
                ctx.project_id,
                connection_id=config.connection_id,
                model_id=config.model_id,
                only_changed=config.only_changed,
                scene_id=config.scene_id,
                max_enqueue=WORKFLOW_MAX_SHOTS_PER_RUN,
            )
        except NodeExecutionError as exc:
            return failed(exc.category, exc.message)
        tasks: list[GenerationTaskRecord] = result.pop("tasks_to_schedule")
        output = {
            **result,
            "status": "launched",
            "execution_kind": KIND_PROVIDER_TASK,
        }
        logs = [
            f"Launched batch {result['batch_id']} on {result['provider_type']} connection "
            f"{result['connection_id']} (model {result['model_id']}): {len(result['task_ids'])} task(s), "
            f"{len(result['skipped_shot_ids'])} unchanged, {len(result['blocked_shot_ids'])} blocked."
        ]
        return NodeOutcome(state="succeeded", output=output, logs=logs, generation_tasks=tasks)


def _task_failure_category(task: GenerationTaskRecord) -> str:
    if task.error_category:
        return task.error_category
    return f"task_{task.state.value}"


class WaitForTaskExecutor(NodeExecutor):
    node_type = "WaitForTask"
    kind: ExecutorKind = "real"

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        upstream = inputs.get("task") or {}
        if not isinstance(upstream.get("task_ids"), list):
            return failed(MISSING_UPSTREAM_OUTPUT, "WaitForTask needs a VideoGenerate output with task_ids.")
        output = {
            "task_ids": list(upstream["task_ids"]),
            "blocked_shot_ids": list(upstream.get("blocked_shot_ids") or []),
            "status": "waiting",
            "execution_kind": KIND_PROVIDER_ARTIFACT,
        }
        return await self.poll(ctx, node, output)

    async def poll(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, output: dict[str, Any]
    ) -> NodeOutcome:
        repository = ctx.repository
        task_ids = [str(tid) for tid in output.get("task_ids") or []]
        tasks: list[GenerationTaskRecord] = []
        for tid in task_ids:
            task = await repository.get_generation_task(tid)
            if task is None:
                return failed("task_missing", f"Generation task {tid} no longer exists.", output)
            if task.state in _TERMINAL_TASK_STATES and task.state != QueueTaskState.SUCCEEDED:
                # The operator retried the failed shot from the queue: wait for that task
                # instead of failing the run on the superseded attempt.
                retry = await repository.get_latest_generation_task_for_shot(task.shot_id)
                if retry is not None and retry.id != task.id and retry.created_at > task.created_at:
                    task = retry
            tasks.append(task)
        # Frame-chained shots blocked at launch are auto-enqueued by the queue once their
        # upstream shot succeeds; wait for those follow-up tasks too.
        for shot_id in output.get("blocked_shot_ids") or []:
            follow_up = await repository.get_latest_generation_task_for_shot(str(shot_id))
            if (
                follow_up is not None
                and follow_up.id not in task_ids
                and (ctx.run_started_at is None or follow_up.created_at >= ctx.run_started_at)
            ):
                tasks.append(follow_up)
        pending = [task for task in tasks if task.state not in _TERMINAL_TASK_STATES]
        if pending:
            return NodeOutcome(
                state="running",
                output={**output, "status": "waiting", "pending_task_ids": [t.id for t in pending]},
                logs=[f"Waiting for {len(pending)} of {len(tasks)} generation task(s)."],
            )
        bad = [task for task in tasks if task.state != QueueTaskState.SUCCEEDED]
        if bad:
            first = bad[0]
            detail = SecretRedactor.redact_text(first.error_message_redacted or first.state.value)
            return failed(
                _task_failure_category(first),
                f"{len(bad)} generation task(s) did not succeed; task {first.id}: {detail}",
                {**output, "failed_task_ids": [t.id for t in bad]},
            )
        return NodeOutcome(
            state="succeeded",
            output={
                **output,
                "status": "succeeded",
                "task_ids": [t.id for t in tasks],
                "take_ids": [t.take_id for t in tasks if t.take_id],
                "asset_ids": [t.result_asset_id for t in tasks if t.result_asset_id],
                "pending_task_ids": [],
            },
            logs=[f"All {len(tasks)} generation task(s) succeeded."],
        )


class TimelineAssembleExecutor(NodeExecutor):
    node_type = "TimelineAssemble"
    kind: ExecutorKind = "real"
    config_model = TimelineAssembleConfig

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        try:
            config = parse_config(TimelineAssembleConfig, node)
            values = {
                "name": config.name,
                "aspect_ratio": config.aspect_ratio,
                "fps": config.fps,
                "allow_missing_shots": config.allow_missing_shots,
                "default_transition": config.default_transition,
                "transition_duration_seconds": config.transition_duration_seconds,
                "title_card": {},
                "subtitle_format": "srt",
                "subtitle_content": "",
                "audio_tracks": [],
                "custom_clips": None,
            }
            result = await ctx.assemble_timeline(ctx.project_id, values)
        except NodeExecutionError as exc:
            return failed(exc.category, exc.message)
        return NodeOutcome(
            state="succeeded",
            output={
                "sequence_id": result["sequence_id"],
                "clip_count": result["clip_count"],
                "total_duration_seconds": result["total_duration_seconds"],
                "warning_count": len(result.get("warnings") or []),
                "missing_shot_ids": list(result.get("missing_shot_ids") or [])[:500],
                "status": "assembled",
                "execution_kind": KIND_TIMELINE,
            },
            logs=[f"Assembled sequence {result['sequence_id']} with {result['clip_count']} clip(s)."],
        )


class VideoExportExecutor(NodeExecutor):
    node_type = "VideoExport"
    kind: ExecutorKind = "real"
    config_model = VideoExportConfig

    async def start(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, inputs: dict[str, dict[str, Any]]
    ) -> NodeOutcome:
        upstream = inputs.get("timeline") or {}
        sequence_id = upstream.get("sequence_id")
        if not isinstance(sequence_id, str) or not sequence_id:
            return failed(MISSING_UPSTREAM_OUTPUT, "VideoExport needs a TimelineAssemble output with sequence_id.")
        try:
            config = parse_config(VideoExportConfig, node)
            export_id = await ctx.launch_export(
                ctx.project_id,
                sequence_id=sequence_id,
                aspect_ratio=config.aspect_ratio,
                fps=config.fps,
                resolution=config.resolution,
            )
        except NodeExecutionError as exc:
            return failed(exc.category, exc.message)
        output = {
            "export_id": export_id,
            "sequence_id": sequence_id,
            "status": "queued",
            "execution_kind": KIND_EXPORT,
        }
        return NodeOutcome(
            state="running",
            output=output,
            logs=[f"Launched export {export_id}; waiting for the verified MP4."],
            export_ids=[export_id],
        )

    async def poll(
        self, ctx: ExecutionContext, node: WorkflowNodeDef, output: dict[str, Any]
    ) -> NodeOutcome:
        export_id = str(output.get("export_id") or "")
        job = await ctx.repository.get_export_job(export_id)
        if job is None or job.project_id != ctx.project_id:
            return failed("export_missing", f"Export {export_id} no longer exists.", output)
        if job.state in (ExportJobState.QUEUED, ExportJobState.RUNNING):
            return NodeOutcome(
                state="running",
                output={**output, "status": job.state.value},
                logs=[f"Export {export_id} is {job.state.value}."],
            )
        if job.state == ExportJobState.SUCCEEDED and job.output_asset_id:
            return NodeOutcome(
                state="succeeded",
                output={**output, "status": "succeeded", "asset_id": job.output_asset_id},
                logs=[f"Export {export_id} succeeded (FFprobe-verified asset {job.output_asset_id})."],
            )
        category = "export_canceled" if job.state == ExportJobState.CANCELED else "export_failed"
        return failed(category, job.error_message_redacted or f"Export ended {job.state.value}.", output)


_REAL_EXECUTORS: tuple[NodeExecutor, ...] = (
    ScriptInputExecutor(),
    ScriptAnalyzeExecutor(),
    StoryBibleBuildExecutor(),
    SceneBreakdownExecutor(),
    ShotBreakdownExecutor(),
    PromptTemplateExecutor(),
    ManualApprovalExecutor(),
    VideoGenerateExecutor(),
    WaitForTaskExecutor(),
    TimelineAssembleExecutor(),
    VideoExportExecutor(),
)

EXECUTOR_REGISTRY: dict[str, NodeExecutor] = {
    node_type: SimulatedExecutor(node_type) for node_type in NODE_CATALOG
}
EXECUTOR_REGISTRY.update({executor.node_type: executor for executor in _REAL_EXECUTORS})


def executor_for(node_type: str) -> NodeExecutor:
    return EXECUTOR_REGISTRY[node_type]


def node_type_catalog() -> list[dict[str, Any]]:
    """Public description of every node type (ports, executor kind, quota, config schema)."""
    return [
        {
            "node_type": node_type,
            "inputs": dict(ports["inputs"]),
            "outputs": dict(ports["outputs"]),
            "executor": EXECUTOR_REGISTRY[node_type].kind,
            "spends_quota": EXECUTOR_REGISTRY[node_type].spends_quota,
            "cacheable": EXECUTOR_REGISTRY[node_type].cacheable,
            "config_schema": EXECUTOR_REGISTRY[node_type].config_schema(),
        }
        for node_type, ports in NODE_CATALOG.items()
    ]
