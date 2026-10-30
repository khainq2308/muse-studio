"""Use cases of Character DNA version 2 (docs/CHARACTER_DNA_SPEC.md, step 1A).

Upgrade a character from DNA version 1, edit fields with a source, approve proposed values and read
readiness. A version-2 profile reaches no prompt in step 1A: ``immutable_traits`` and
``reference_asset_ids`` are never written here, so every shot compiles exactly as before.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import StoryBibleEntry
from muse_orchestrator.services.character_dna import (
    CharacterDnaV2,
    DnaEditError,
    apply_changes,
    approve,
    is_v2,
    readiness,
    upgrade_from_v1,
)

# Same ceiling as the Story Bible upsert (api/pipeline.py MAX_MUTABLE_ATTRIBUTES_CHARS).
MAX_ATTRIBUTES_CHARS = 32_768


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class CharacterDnaService:
    def __init__(self, repository: StudioRepository) -> None:
        self.repository = repository

    async def _character(self, project_id: str, code_name: str) -> StoryBibleEntry:
        if await self.repository.get_project(project_id) is None:
            raise ApplicationError(404, "Project không tồn tại.")
        entry = await self.repository.get_story_bible_entry(project_id, code_name)
        if entry is None:
            raise ApplicationError(404, f"Không có mục Story Bible '{code_name}'.")
        if entry.entry_type != "character":
            raise ApplicationError(422, "DNA chỉ áp dụng cho nhân vật.", category="not_a_character", retryable=False)
        return entry

    @staticmethod
    def _profile(entry: StoryBibleEntry) -> CharacterDnaV2:
        if not is_v2(entry.mutable_attributes):
            raise ApplicationError(
                409, "Nhân vật chưa nâng cấp lên DNA v2.", category="dna_not_upgraded", retryable=False
            )
        return CharacterDnaV2.model_validate(entry.mutable_attributes["dna"])

    async def _save(self, entry: StoryBibleEntry, attributes: dict[str, Any]) -> None:
        if len(json.dumps(attributes, ensure_ascii=False)) > MAX_ATTRIBUTES_CHARS:
            raise ApplicationError(
                422, f"mutable_attributes exceeds {MAX_ATTRIBUTES_CHARS} characters",
                category="dna_too_large", retryable=False,
            )
        # A new dict, so the JSON column registers the change.
        entry.mutable_attributes = attributes
        await self.repository.commit_pipeline_changes()

    async def get(self, project_id: str, code_name: str) -> tuple[StoryBibleEntry, CharacterDnaV2 | None]:
        entry = await self._character(project_id, code_name)
        return entry, (self._profile(entry) if is_v2(entry.mutable_attributes) else None)

    async def upgrade(self, project_id: str, code_name: str, *, dry_run: bool) -> CharacterDnaV2:
        """Build the version-2 profile; with ``dry_run`` nothing is written (spec 14.2)."""
        entry = await self._character(project_id, code_name)
        if is_v2(entry.mutable_attributes):
            raise ApplicationError(409, "Nhân vật đã ở DNA v2.", category="dna_already_v2", retryable=False)
        attributes = dict(entry.mutable_attributes or {})
        profile = upgrade_from_v1(
            display_name=entry.display_name, attributes=attributes,
            immutable_traits=entry.immutable_traits or "", now=_now(),
        )
        if not dry_run:
            if "dna" in attributes:
                attributes["dna_v1"] = attributes["dna"]
            attributes["dna"] = profile.model_dump(mode="json")
            await self._save(entry, attributes)
        return profile

    async def change(
        self, project_id: str, code_name: str, changes: list[dict[str, Any]], source: dict[str, Any] | None
    ) -> CharacterDnaV2:
        entry = await self._character(project_id, code_name)
        try:
            profile = apply_changes(self._profile(entry), changes, source=source, now=_now())
        except DnaEditError as exc:
            raise ApplicationError(422, str(exc), category="dna_invalid", retryable=False) from exc
        await self._save(entry, {**entry.mutable_attributes, "dna": profile.model_dump(mode="json")})
        return profile

    async def approve(self, project_id: str, code_name: str, paths: list[str]) -> CharacterDnaV2:
        entry = await self._character(project_id, code_name)
        try:
            profile = approve(self._profile(entry), paths, now=_now())
        except DnaEditError as exc:
            raise ApplicationError(422, str(exc), category="dna_invalid", retryable=False) from exc
        await self._save(entry, {**entry.mutable_attributes, "dna": profile.model_dump(mode="json")})
        return profile

    @staticmethod
    def readiness(profile: CharacterDnaV2) -> list[str]:
        return readiness(profile)
