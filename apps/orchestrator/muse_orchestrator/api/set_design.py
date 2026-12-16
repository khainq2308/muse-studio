"""Set design of a location: wall-by-wall layout, floor plan and cameras (P2 of
docs/research/2026-12-11-set-design-workflow.md)."""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field

from muse_orchestrator.api.arq_dispatch import schedule_reference_image_job
from muse_orchestrator.api.dependencies import get_reference_image_service, get_set_design_service
from muse_orchestrator.api.reference_images import ReferenceImageGenerateIn, ReferenceImageJobOut, _serialize
from muse_orchestrator.application.reference_image_service import ReferenceImageService
from muse_orchestrator.application.set_design_service import SetDesignService
from muse_orchestrator.core.security import verify_single_admin
from muse_orchestrator.models.domain import StoryBibleEntry
from muse_orchestrator.services.set_design import (
    MAX_WALL_CHARS,
    CameraHeight,
    CameraLens,
    SetCamera,
    SetDesign,
    Side,
    camera_sentence,
    walls_layout,
)

router = APIRouter(prefix="/api/v1/projects/{project_id}/locations/{code_name}/set", tags=["Set design"])

CameraId = Annotated[str, Field(pattern=r"^cam_[0-9a-f]{8}$")]


class SetCameraOut(BaseModel):
    id: str
    label: str
    x: float | None
    y: float | None
    facing: Side
    position: str
    height: CameraHeight
    lens: CameraLens
    view_asset_id: str | None
    view_approved: bool
    # What the camera sees, wall by wall, as the view and first-frame prompts say it.
    sentence: str
    # Shots of the location taken from this camera.
    shot_count: int


class SetDesignOut(BaseModel):
    location_code: str
    display_name: str
    walls: dict[Side, str]
    # The walls in compass order, as the prompts say them; empty without walls.
    layout: str
    floor_plan_asset_id: str | None
    cameras: list[SetCameraOut]


class SetWallsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Every side the set has; a side left out (or empty) is cleared.
    walls: dict[Side, Annotated[str, Field(max_length=MAX_WALL_CHARS)]]


class SetCameraIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str | None = Field(default=None, min_length=1, max_length=16)
    x: float | None = Field(default=None, ge=0, le=1)
    y: float | None = Field(default=None, ge=0, le=1)
    facing: Side
    position: str = Field(default="", max_length=200)
    height: CameraHeight = "eye_level"
    lens: CameraLens = "normal"


class SetCameraUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str | None = Field(default=None, min_length=1, max_length=16)
    x: float | None = Field(default=None, ge=0, le=1)
    y: float | None = Field(default=None, ge=0, le=1)
    facing: Side | None = None
    position: str | None = Field(default=None, max_length=200)
    height: CameraHeight | None = None
    lens: CameraLens | None = None
    # Approve or reject the camera's current view; moving the camera clears the approval.
    view_approved: bool | None = None


def _camera_out(design: SetDesign, camera: SetCamera, counts: dict[str, int]) -> SetCameraOut:
    return SetCameraOut(
        **camera.model_dump(exclude={"id"}), id=camera.id,
        sentence=camera_sentence(design, camera), shot_count=counts.get(camera.id, 0),
    )


def _design_out(entry: StoryBibleEntry, design: SetDesign, counts: dict[str, int]) -> SetDesignOut:
    return SetDesignOut(
        location_code=entry.code_name,
        display_name=entry.display_name,
        walls=dict(design.walls),
        layout=walls_layout(design),
        floor_plan_asset_id=design.floor_plan_asset_id,
        cameras=[_camera_out(design, c, counts) for c in design.cameras],
    )


async def _out(service: SetDesignService, project_id: str, code_name: str) -> SetDesignOut:
    entry, design = await service.get(project_id, code_name)
    return _design_out(entry, design, await service.shot_counts(project_id, code_name))


@router.get("", response_model=SetDesignOut)
async def get_set_design(
    project_id: str, code_name: str,
    service: SetDesignService = Depends(get_set_design_service),
) -> SetDesignOut:
    """The location's set design; an empty one when nothing was set yet."""
    return await _out(service, project_id, code_name)


@router.put("/walls", response_model=SetDesignOut)
async def put_set_walls(
    project_id: str, code_name: str, payload: SetWallsIn,
    service: SetDesignService = Depends(get_set_design_service),
    actor: str = Depends(verify_single_admin),
) -> SetDesignOut:
    """Replace the wall-by-wall layout, in compass terms (north, north_east, …)."""
    await service.put_walls(project_id, code_name, dict(payload.walls))
    return await _out(service, project_id, code_name)


@router.post("/floor-plan", response_model=ReferenceImageJobOut, status_code=status.HTTP_202_ACCEPTED)
async def generate_set_floor_plan(
    project_id: str, code_name: str, payload: ReferenceImageGenerateIn, request: Request,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> ReferenceImageJobOut:
    """Render the floor plan (a 90° cutaway seen from above, north at the top) from the layout and the
    location sheet. On success it replaces the location's plan. Spends one image generation."""
    job = await service.create_set_plan_job(
        project_id, code_name, connection_id=payload.connection_id, model_id=payload.model_id, prompt=payload.prompt,
    )
    await schedule_reference_image_job(request, job.id)
    return _serialize(job)


@router.post("/cameras", response_model=SetCameraOut, status_code=status.HTTP_201_CREATED)
async def add_set_camera(
    project_id: str, code_name: str, payload: SetCameraIn,
    service: SetDesignService = Depends(get_set_design_service),
    actor: str = Depends(verify_single_admin),
) -> SetCameraOut:
    """Place a camera; without a label it is the next free C1, C2, …"""
    entry, camera = await service.add_camera(project_id, code_name, payload.model_dump())
    _, design = await service.get(project_id, code_name)
    return _camera_out(design, camera, {})


@router.patch("/cameras/{camera_id}", response_model=SetCameraOut)
async def update_set_camera(
    project_id: str, code_name: str, camera_id: CameraId, payload: SetCameraUpdateIn,
    service: SetDesignService = Depends(get_set_design_service),
    actor: str = Depends(verify_single_admin),
) -> SetCameraOut:
    """Move, turn, rename a camera or approve its view."""
    _, camera = await service.update_camera(project_id, code_name, camera_id, payload.model_dump(exclude_unset=True))
    _, design = await service.get(project_id, code_name)
    return _camera_out(design, camera, await service.shot_counts(project_id, code_name))


@router.delete("/cameras/{camera_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_set_camera(
    project_id: str, code_name: str, camera_id: CameraId,
    service: SetDesignService = Depends(get_set_design_service),
    actor: str = Depends(verify_single_admin),
) -> Response:
    """Remove a camera; the shots taken from it go back to the location's own references."""
    await service.delete_camera(project_id, code_name, camera_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/cameras/{camera_id}/view", response_model=ReferenceImageJobOut, status_code=status.HTTP_202_ACCEPTED)
async def generate_set_camera_view(
    project_id: str, code_name: str, camera_id: CameraId, payload: ReferenceImageGenerateIn, request: Request,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> ReferenceImageJobOut:
    """Render the empty set seen from the camera, from the floor plan and the camera's per-wall
    sentence. On success it becomes the camera's view, waiting for approval. Spends one image generation."""
    job = await service.create_set_view_job(
        project_id, code_name, camera_id,
        connection_id=payload.connection_id, model_id=payload.model_id, prompt=payload.prompt,
    )
    await schedule_reference_image_job(request, job.id)
    return _serialize(job)


suggestions_router = APIRouter(prefix="/api/v1/projects/{project_id}", tags=["Set design"])


class SetCameraSuggestionOut(BaseModel):
    """A camera to take a shot from: the shot has none, or its camera has a set object the shot
    names behind it. Apply it with the shot PATCH (``set_camera_id``)."""

    model_config = ConfigDict(extra="forbid")

    shot_id: str
    location_code: str
    current_camera_id: str | None
    current_camera_label: str | None
    current_behind: list[str] = Field(description="Set objects the shot names that stand behind its current camera.")
    camera_id: str
    camera_label: str
    view_approved: bool
    seen: list[str] = Field(description="Set objects the shot names that the suggested camera sees (English element names).")


@suggestions_router.get("/set-camera-suggestions", response_model=list[SetCameraSuggestionOut])
async def list_set_camera_suggestions(
    project_id: str,
    service: SetDesignService = Depends(get_set_design_service),
) -> list[SetCameraSuggestionOut]:
    return [SetCameraSuggestionOut(**item) for item in await service.camera_suggestions(project_id)]
