"""Use cases of a location's set design: its wall-by-wall layout and its cameras (P2 of
docs/research/2026-12-11-set-design-workflow.md). Images (floor plan, camera views) are rendered by
``ReferenceImageService``; the data lives in the location entry (services/set_design.py)."""
from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.application.pipeline_service import PipelineService
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import StoryBibleEntry
from muse_orchestrator.services.set_design import (
    MAX_CAMERAS,
    MAX_WALL_CHARS,
    SIDES,
    SetCamera,
    SetDesign,
    behind_camera_issues,
    camera_fit,
    find_camera,
    new_camera_id,
    next_label,
    stored_set,
    suggest_camera,
    with_set,
)

# Moving or turning a camera makes its view show another picture: it has to be approved again.
_GEOMETRY = ("x", "y", "facing", "position", "height", "lens")


def _camera(**values: Any) -> SetCamera:
    try:
        return SetCamera.model_validate(values)
    except ValidationError as exc:
        error = exc.errors()[0]
        field = ".".join(str(p) for p in error.get("loc", ()))
        raise ApplicationError(422, f"Máy quay không hợp lệ ({field}): {error['msg']}", category="set_invalid",
                               retryable=False) from exc


class SetDesignService:
    def __init__(self, repository: StudioRepository) -> None:
        self.repository = repository

    async def _location(
        self, project_id: str, code_name: str, *, lock: bool = True
    ) -> tuple[StoryBibleEntry, SetDesign]:
        # A write reads the entry locked: the worker attaching a view writes the same JSON column.
        entry = (
            await self.repository.lock_story_bible_entry(project_id, code_name=code_name) if lock
            else await self.repository.get_story_bible_entry(project_id, code_name)
        )
        if entry is None or entry.entry_type != "location":
            raise ApplicationError(404, "Không tìm thấy bối cảnh trong Story Bible.")
        return entry, stored_set(entry.mutable_attributes) or SetDesign()

    async def _save(self, project_id: str, entry: StoryBibleEntry, design: SetDesign) -> SetDesign:
        entry.mutable_attributes = with_set(entry.mutable_attributes, design)
        await self.repository.session.flush()
        # The camera lint and the first-frame setting line depend on the set.
        await PipelineService(self.repository).recompile_project_shots(project_id, commit=False)
        await self.repository.commit_pipeline_changes()
        return design

    async def get(self, project_id: str, code_name: str) -> tuple[StoryBibleEntry, SetDesign]:
        return await self._location(project_id, code_name, lock=False)

    async def put_walls(self, project_id: str, code_name: str, walls: dict[str, str]) -> tuple[StoryBibleEntry, SetDesign]:
        entry, design = await self._location(project_id, code_name)
        unknown = [side for side in walls if side not in SIDES]
        if unknown:
            raise ApplicationError(422, f"Hướng '{unknown[0]}' không hợp lệ.", category="set_invalid", retryable=False)
        if any(len(text or "") > MAX_WALL_CHARS for text in walls.values()):
            raise ApplicationError(422, f"Mỗi bức tường tối đa {MAX_WALL_CHARS} ký tự.", category="set_invalid",
                                   retryable=False)
        new_walls = {side: " ".join(text.split()) for side, text in walls.items() if text and text.strip()}
        if new_walls != design.walls:
            # Views drawn from the old layout would contradict the words the first frame now says.
            for camera in design.cameras:
                camera.view_approved = False
        design.walls = new_walls
        return entry, await self._save(project_id, entry, design)

    async def add_camera(self, project_id: str, code_name: str, fields: dict[str, Any]) -> tuple[StoryBibleEntry, SetCamera]:
        entry, design = await self._location(project_id, code_name)
        if len(design.cameras) >= MAX_CAMERAS:
            raise ApplicationError(422, f"Một bối cảnh tối đa {MAX_CAMERAS} máy quay.", category="set_invalid",
                                   retryable=False)
        label = (fields.pop("label", None) or "").strip() or next_label(design)
        if any(c.label == label for c in design.cameras):
            raise ApplicationError(409, f"Bối cảnh đã có máy {label}.", category="set_invalid", retryable=False)
        camera = _camera(id=new_camera_id(), label=label, **fields)
        design.cameras.append(camera)
        await self._save(project_id, entry, design)
        return entry, camera

    async def update_camera(
        self, project_id: str, code_name: str, camera_id: str, fields: dict[str, Any]
    ) -> tuple[StoryBibleEntry, SetCamera]:
        entry, design = await self._location(project_id, code_name)
        camera = find_camera(design, camera_id)
        if camera is None:
            raise ApplicationError(404, "Không tìm thấy máy quay trong bối cảnh này.")
        label = fields.get("label")
        if label is not None and any(c.label == label and c.id != camera.id for c in design.cameras):
            raise ApplicationError(409, f"Bối cảnh đã có máy {label}.", category="set_invalid", retryable=False)
        moved = any(k in fields and fields[k] != getattr(camera, k) for k in _GEOMETRY)
        if moved and fields.get("view_approved"):
            # The view was drawn for where the camera stood before this request.
            raise ApplicationError(422, "Không duyệt được ảnh góc nhìn cùng lúc với việc di chuyển máy.",
                                   category="set_invalid", retryable=False)
        values = {**camera.model_dump(), **fields}
        if moved:
            values["view_approved"] = False
        if values.get("view_approved") and not values.get("view_asset_id"):
            raise ApplicationError(422, "Máy quay chưa có ảnh góc nhìn để duyệt.", category="set_invalid",
                                   retryable=False)
        updated = _camera(**values)
        design.cameras = [updated if c.id == camera.id else c for c in design.cameras]
        await self._save(project_id, entry, design)
        return entry, updated

    async def delete_camera(self, project_id: str, code_name: str, camera_id: str) -> None:
        entry, design = await self._location(project_id, code_name)
        if find_camera(design, camera_id) is None:
            raise ApplicationError(404, "Không tìm thấy máy quay trong bối cảnh này.")
        design.cameras = [c for c in design.cameras if c.id != camera_id]
        # Shots taken from it go back to the location's own references.
        for shot in await self.repository.list_project_shots(project_id) or []:
            state = shot.shot_state if isinstance(shot.shot_state, dict) else None
            if state and state.get("set_camera") == camera_id:
                rest = {k: v for k, v in state.items() if k != "set_camera"}
                shot.shot_state = rest or None
        await self._save(project_id, entry, design)

    async def shot_counts(self, project_id: str, code_name: str) -> dict[str, int]:
        """Per camera id, how many shots of the location are taken from it."""
        counts: dict[str, int] = {}
        for shot in await self.repository.list_project_shots(project_id) or []:
            state = shot.shot_state if isinstance(shot.shot_state, dict) else None
            if shot.location_code == code_name and state and state.get("set_camera"):
                counts[state["set_camera"]] = counts.get(state["set_camera"], 0) + 1
        return counts

    async def camera_suggestions(self, project_id: str) -> list[dict[str, Any]]:
        """For each shot in a location with cameras that has no camera, or whose camera has a set
        object the shot names behind it (SET_CAMERA_BEHIND), the camera that frames what the shot
        names; shots whose texts name nothing the set places get no suggestion. Read-only: applying
        one is the shot PATCH with ``set_camera_id``."""
        if await self.repository.get_project(project_id) is None:
            raise ApplicationError(404, "Không tìm thấy project.")
        locations = {
            entry.code_name: design
            for entry in await self.repository.list_story_bible_entries(project_id)
            if entry.entry_type == "location"
            and (design := stored_set(entry.mutable_attributes)) is not None
            and design.cameras
        }
        suggestions: list[dict[str, Any]] = []
        for shot in await self.repository.list_project_shots(project_id) or []:
            design = locations.get(shot.location_code or "")
            if design is None:
                continue
            # The texts the camera lint reads (application/pipeline_service.py, _set_camera_issues).
            texts = [shot.composition or "", shot.action_start or shot.action or ""]
            state = shot.shot_state if isinstance(shot.shot_state, dict) else {}
            current = find_camera(design, state.get("set_camera"))
            if current is not None and not behind_camera_issues(design, current, texts):
                continue
            best = suggest_camera(design, texts)
            if best is None or (current is not None and best.camera_id == current.id):
                continue
            camera = find_camera(design, best.camera_id)
            assert camera is not None
            suggestions.append({
                "shot_id": shot.id,
                "location_code": shot.location_code,
                "current_camera_id": current.id if current else None,
                "current_camera_label": current.label if current else None,
                "current_behind": camera_fit(design, current, texts).behind if current else [],
                "camera_id": camera.id,
                "camera_label": camera.label,
                "view_approved": camera.view_approved,
                "seen": best.seen,
            })
        return suggestions
