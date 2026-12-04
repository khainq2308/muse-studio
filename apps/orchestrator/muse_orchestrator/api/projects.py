from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Body, Depends, Query, status
from pydantic import BaseModel, Field

from muse_orchestrator.api.assets import AssetOut, to_asset_out
from muse_orchestrator.api.dependencies import get_asset_service, get_project_service
from muse_orchestrator.api.response_types import JsonValue
from muse_orchestrator.application.services import AssetService, ProjectService
from muse_orchestrator.core.security import verify_single_admin
from muse_orchestrator.models.domain import Project, ProjectRevision

router = APIRouter(prefix="/api/v1/projects", tags=["Projects"])


class ProjectCreateIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    description: str = Field(default="", max_length=2000)
    aspect_ratio: str = Field(default="16:9", pattern=r"^(16:9|9:16|1:1|21:9)$")
    fps: int = Field(default=24, ge=12, le=60)
    # Lengths match the projects table columns.
    style_preset: str = Field(default="2d_anime_cinematic", min_length=1, max_length=128)
    language: str = Field(default="vi", min_length=1, max_length=16)
    output_profile: str = Field(default="1080p_h264", min_length=1, max_length=64)


class ProjectUpdateIn(BaseModel):
    """Project settings to change; omitted fields keep their value."""

    model_config = {"extra": "forbid"}

    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=2000)
    aspect_ratio: str | None = Field(default=None, pattern=r"^(16:9|9:16|1:1|21:9)$")
    fps: int | None = Field(default=None, ge=12, le=60)
    style_preset: str | None = Field(default=None, min_length=1, max_length=128)
    language: str | None = Field(default=None, min_length=1, max_length=16)
    output_profile: str | None = Field(default=None, min_length=1, max_length=64)


class ProjectOut(BaseModel):
    id: str
    name: str
    description: str
    aspect_ratio: str
    fps: int
    style_preset: str
    language: str
    output_profile: str
    current_revision_num: int
    asset_count: int = 0
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class ProjectListItemOut(ProjectOut):
    last_activity_at: datetime = Field(
        description=(
            "Latest change to the project or its shots, Story Bible entries, generation tasks, "
            "image jobs or timelines; updated_at only follows the project's own settings."
        )
    )


class ProjectDuplicateIn(BaseModel):
    model_config = {"extra": "forbid"}

    include_content: bool = Field(
        default=False,
        description=(
            "Also copy the Story Bible, script revisions, scenes and shots (new ids, remapped "
            "links, reference images stored again). Takes, generated media, tasks, exports, "
            "timelines and workflows are never copied."
        ),
    )
    story_bible_only: bool = Field(
        default=False,
        description=(
            "Start the next episode of a series: copy only the Story Bible with its reference "
            "images (and the project settings), no script revisions, scenes or shots."
        ),
    )
    name: str | None = Field(
        default=None, min_length=1, max_length=255, description="Name of the copy; default '<name> (Copy)'."
    )


class ProjectDuplicateCopiedOut(BaseModel):
    story_bible_entries: int
    script_revisions: int
    scenes: int
    shots: int
    reference_assets: int
    references_dropped: int = Field(
        description=(
            "Distinct referenced asset ids not copied (outside the project, missing on disk, "
            "not an image or too large); the copy no longer references them."
        )
    )


class ProjectDuplicateOut(ProjectOut):
    include_content: bool
    copied: ProjectDuplicateCopiedOut


class RevisionOut(BaseModel):
    id: str
    project_id: str
    revision_number: int
    commit_message: str
    snapshot_json: dict[str, JsonValue]
    created_at: datetime

    model_config = {"from_attributes": True}


def _project_out(project: Project, asset_count: int = 0) -> ProjectOut:
    return ProjectOut(
        id=project.id,
        name=project.name,
        description=project.description,
        aspect_ratio=project.aspect_ratio,
        fps=project.fps,
        style_preset=project.style_preset,
        language=project.language,
        output_profile=project.output_profile,
        current_revision_num=project.current_revision_num,
        asset_count=asset_count,
        created_at=project.created_at,
        updated_at=project.updated_at,
    )


@router.post("", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
async def create_project(
    payload: ProjectCreateIn,
    service: ProjectService = Depends(get_project_service),
    actor: str = Depends(verify_single_admin),
) -> ProjectOut:
    project = await service.create_project(payload.model_dump(), actor)
    return _project_out(project)


@router.patch("/{project_id}", response_model=ProjectOut)
async def update_project(
    project_id: str,
    payload: ProjectUpdateIn,
    service: ProjectService = Depends(get_project_service),
    actor: str = Depends(verify_single_admin),
) -> ProjectOut:
    """Change the project's name, description, aspect ratio, frame rate, style, language or
    output profile. Takes already rendered keep their shape; new settings apply to what is
    generated and exported next."""
    project = await service.update_project(project_id, payload.model_dump(exclude_unset=True), actor)
    return _project_out(project)


@router.get("", response_model=list[ProjectListItemOut])
async def list_projects(
    service: ProjectService = Depends(get_project_service),
) -> list[ProjectListItemOut]:
    """Every project, most recently active first (see ``last_activity_at``)."""
    return [
        ProjectListItemOut(**_project_out(project, asset_count).model_dump(), last_activity_at=last_activity)
        for project, asset_count, last_activity in await service.list_projects()
    ]


@router.post(
    "/{project_id}/duplicate",
    response_model=ProjectDuplicateOut,
    status_code=status.HTTP_201_CREATED,
)
async def duplicate_project(
    project_id: str,
    payload: ProjectDuplicateIn | None = Body(default=None),
    service: ProjectService = Depends(get_project_service),
    actor: str = Depends(verify_single_admin),
) -> ProjectDuplicateOut:
    """Duplicate a project. Without a body (or ``include_content: false``) only settings are copied."""
    story_bible_only = bool(payload and payload.story_bible_only)
    include_content = bool(payload and payload.include_content) or story_bible_only
    project, counts = await service.duplicate_project(
        project_id,
        include_content=include_content,
        story_bible_only=story_bible_only,
        name=payload.name.strip() if payload and payload.name and payload.name.strip() else None,
        actor=actor,
    )
    base = _project_out(project)
    return ProjectDuplicateOut(
        **base.model_dump(),
        include_content=include_content,
        copied=ProjectDuplicateCopiedOut(
            story_bible_entries=counts.story_bible_entries,
            script_revisions=counts.script_revisions,
            scenes=counts.scenes,
            shots=counts.shots,
            reference_assets=counts.reference_assets,
            references_dropped=counts.references_dropped,
        ),
    )


@router.get("/{project_id}/assets", response_model=list[AssetOut])
async def list_project_assets(
    project_id: str,
    asset_type: str | None = Query(default=None, min_length=1, max_length=32, pattern=r"^[a-z][a-z0-9_]*$"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=100_000),
    service: AssetService = Depends(get_asset_service),
    actor: str = Depends(verify_single_admin),
) -> list[AssetOut]:
    """Assets of one project, newest first, optionally filtered by ``asset_type`` (e.g. ``audio``)."""
    assets = await service.list_project_assets(project_id, asset_type, limit, offset)
    return [to_asset_out(asset) for asset in assets]


@router.get("/{project_id}/revisions", response_model=list[RevisionOut])
async def list_project_revisions(
    project_id: str,
    service: ProjectService = Depends(get_project_service),
) -> list[RevisionOut]:
    revisions: list[ProjectRevision] = await service.list_revisions(project_id)
    return [RevisionOut.model_validate(revision) for revision in revisions]
