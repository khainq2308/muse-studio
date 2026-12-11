"""Copy a project's authored content (Story Bible, script revisions, scenes, shots) into a new project.

This is deliberately not the backup -> restore path (ADR-009): a backup archive carries takes,
generated media, tasks and exports, which a content duplicate must not copy, and restore treats
its input as untrusted. The id remapping follows the same rules as restore (new prefixed ids,
FK columns and late non-FK references such as ``previous_shot_id`` and ``reference_asset_ids``
mapped inside the copy, unmapped references dropped), applied to rows read from this database.
"""

from __future__ import annotations

import asyncio
import copy
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from muse_orchestrator.models.domain import (
    Asset,
    AuditEvent,
    Project,
    ProjectRevision,
    ShotGenerationState,
    ShotRecord,
)
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.services.asset_storage import (
    MAX_UPLOAD_SIZE_BYTES,
    AssetStorageError,
    LocalAssetStorage,
    SavedAssetFile,
)
from muse_orchestrator.services.shot_state import remap_reference_tags
from muse_orchestrator.services.character_references import profile_asset_ids, remap_profile_assets
from muse_orchestrator.services.set_design import remap_set_assets, set_asset_ids

# Reference images the provider path can load (see GenerationQueueService.load_reference_data_uris).
REFERENCE_IMAGE_MIME_TYPES = frozenset({"image/png", "image/jpeg", "image/webp"})
_TIMESTAMP_COLUMNS = frozenset({"created_at", "updated_at"})


@dataclass(frozen=True)
class DuplicatedContentCounts:
    story_bible_entries: int = 0
    script_revisions: int = 0
    scenes: int = 0
    shots: int = 0
    reference_assets: int = 0
    # Distinct referenced asset ids that were not copied: not in this project, missing on
    # disk, not an image, or too large. The copy simply no longer references them.
    references_dropped: int = 0


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


def _clone(row: Any, **overrides: Any) -> Any:
    """A new ORM row with the source row's column values (deep-copied) and fresh timestamps."""
    values = {
        column.key: copy.deepcopy(getattr(row, column.key))
        for column in row.__table__.columns
        if column.key not in _TIMESTAMP_COLUMNS
    }
    values.update(overrides)
    return type(row)(**values)


def _mapped_list(id_map: dict[str, str], values: Any) -> list[str]:
    if not isinstance(values, list):
        return []
    return [id_map[value] for value in values if isinstance(value, str) and value in id_map]


def _read_reference_file(storage: LocalAssetStorage, asset: Asset) -> bytes | None:
    try:
        path = storage.resolve_safe_path(asset.storage_rel_path)
        if not path.is_file() or path.stat().st_size > MAX_UPLOAD_SIZE_BYTES:
            return None
        return path.read_bytes()
    except (AssetStorageError, OSError):
        return None


def _store_copy(
    storage: LocalAssetStorage, project_id: str, asset: Asset, written: list[str]
) -> SavedAssetFile | None:
    content = _read_reference_file(storage, asset)
    if content is None:
        return None
    try:
        # Re-verifies the signature and re-hashes, exactly like an upload.
        saved = storage.save_bytes(project_id, asset.filename, content, asset.mime_type)
    except AssetStorageError:
        return None
    written.append(saved.full_disk_path)
    return saved


def _unlink(paths: list[str]) -> None:
    for item in paths:
        try:
            Path(item).unlink(missing_ok=True)
        except OSError:
            continue


class ProjectContentDuplicator:
    def __init__(self, repository: StudioRepository, storage: LocalAssetStorage) -> None:
        self.repository = repository
        self.storage = storage

    async def duplicate(
        self, original: Project, cloned: Project, revision: ProjectRevision, actor: str,
        *, story_bible_only: bool = False,
    ) -> tuple[Project, DuplicatedContentCounts]:
        entries, revisions, scenes, shots = await self.repository.list_project_duplicable_content(original.id)
        if story_bible_only:
            # The next episode keeps the series' Story Bible and starts with an empty script.
            revisions, scenes, shots = [], [], []
        new_project_id = cloned.id

        referenced: list[str] = []
        for row in [*entries, *shots]:
            for value in row.reference_asset_ids or []:
                if isinstance(value, str) and value not in referenced:
                    referenced.append(value)
        for row in entries:
            # Typed references of a version-2 profile, candidates and rejected ones included.
            attributes = row.mutable_attributes if isinstance(row.mutable_attributes, dict) else None
            for value in [*profile_asset_ids(attributes), *set_asset_ids(attributes)]:
                if value not in referenced:
                    referenced.append(value)
        # Project scoping: only this project's assets can be copied.
        candidates = {
            asset.id: asset
            for asset in await self.repository.list_project_assets_by_ids(original.id, referenced)
        }

        written: list[str] = []
        asset_map: dict[str, str] = {}
        new_assets: list[Asset] = []
        try:
            for asset_id in referenced:
                asset = candidates.get(asset_id)
                if asset is None or asset.mime_type not in REFERENCE_IMAGE_MIME_TYPES:
                    continue
                saved = await asyncio.to_thread(_store_copy, self.storage, new_project_id, asset, written)
                if saved is None:
                    continue
                new_asset_id = _new_id("ast")
                asset_map[asset_id] = new_asset_id
                new_assets.append(
                    _clone(
                        asset,
                        id=new_asset_id,
                        project_id=new_project_id,
                        # Scene/shot links of the original asset have no meaning in the copy.
                        scene_id=None,
                        shot_id=None,
                        storage_rel_path=saved.storage_rel_path,
                        size_bytes=saved.size_bytes,
                        sha256=saved.sha256,
                        mime_type=saved.detected_mime,
                    )
                )

            new_revisions = [
                _clone(row, id=_new_id("scr"), project_id=new_project_id) for row in revisions
            ]
            new_entries = [
                _clone(
                    row,
                    id=_new_id("sbe"),
                    project_id=new_project_id,
                    reference_asset_ids=_mapped_list(asset_map, row.reference_asset_ids),
                    mutable_attributes=remap_set_assets(remap_profile_assets(row.mutable_attributes, asset_map), asset_map),
                )
                for row in entries
            ]
            scene_map = {row.id: _new_id("scn") for row in scenes}
            new_scenes = [
                _clone(row, id=scene_map[row.id], project_id=new_project_id) for row in scenes
            ]
            shot_map = {row.id: _new_id("sht") for row in shots if row.scene_id in scene_map}
            new_shots: list[ShotRecord] = []
            for row in shots:
                if row.id not in shot_map:
                    continue
                new_shots.append(
                    _clone(
                        row,
                        id=shot_map[row.id],
                        project_id=new_project_id,
                        scene_id=scene_map[row.scene_id],
                        previous_shot_id=shot_map.get(row.previous_shot_id or ""),
                        next_shot_id=shot_map.get(row.next_shot_id or ""),
                        reference_asset_ids=_mapped_list(asset_map, row.reference_asset_ids),
                        shot_state=remap_reference_tags(row.shot_state, asset_map),
                        # Generated history is not copied (takes, frames, conditioning frame).
                        selected_take_id=None,
                        first_frame_asset_id=None,
                        last_frame_asset_id=None,
                        # The check judged a frame of the original project.
                        first_frame_qc=None,
                        generation_state=(
                            ShotGenerationState.BLOCKED_REFERENCE
                            if row.generation_state == ShotGenerationState.BLOCKED_REFERENCE
                            else ShotGenerationState.NOT_STARTED
                        ),
                    )
                )

            counts = DuplicatedContentCounts(
                story_bible_entries=len(new_entries),
                script_revisions=len(new_revisions),
                scenes=len(new_scenes),
                shots=len(new_shots),
                reference_assets=len(new_assets),
                references_dropped=len(referenced) - len(asset_map),
            )
            audit = AuditEvent(
                id=_new_id("aud"),
                actor=actor,
                action="project.duplicate",
                target_type="project",
                target_id=new_project_id,
                details_redacted={
                    "duplicated_from": original.id,
                    "include_content": True,
                    "story_bible_only": story_bible_only,
                    "story_bible_entries": counts.story_bible_entries,
                    "script_revisions": counts.script_revisions,
                    "scenes": counts.scenes,
                    "shots": counts.shots,
                    "reference_assets": counts.reference_assets,
                    "references_dropped": counts.references_dropped,
                },
            )
            project = await self.repository.create_project_with_content(
                cloned,
                revision,
                [new_assets, new_revisions, new_entries, new_scenes, new_shots],
                audit,
            )
        except BaseException:
            # Never leave copied files without rows; shielded so a disconnect cannot skip it.
            async def cleanup() -> None:
                try:
                    await self.repository.rollback()
                finally:
                    await asyncio.to_thread(_unlink, list(written))

            await asyncio.shield(asyncio.ensure_future(cleanup()))
            raise
        return project, counts

