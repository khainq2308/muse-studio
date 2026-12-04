"""Use cases of Character DNA version 2 (docs/CHARACTER_DNA_SPEC.md, step 1A).

Upgrade a character from DNA version 1, edit fields with a source, approve proposed values and read
readiness (step 1A); import, classify, approve and reject typed reference images (step 1C);
propose, write, approve and delete continuity rules (step 1D).
``immutable_traits`` is never written here. ``reference_asset_ids`` is written only in typed mode,
where it is derived from the approved references (spec 6.7); in legacy mode it stays untouched.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import StoryBibleEntry
from muse_orchestrator.services.character_rules import add_proposed_rules, approve_rules, delete_rules, put_rules
from muse_orchestrator.services.sheet_check import proposed_from_description
from muse_orchestrator.services.character_references import (
    approve_reference,
    classify,
    confirm_conflict,
    derived_reference_ids,
    import_legacy,
    reference_mode,
    refresh,
    reject_reference,
)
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
MAX_ATTRIBUTES_CHARS = 131_072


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

    async def _sha_of(self, project_id: str, profile: CharacterDnaV2) -> Any:
        """asset id -> file hash, for the profile's references (fingerprints, spec 7)."""
        ids = [r.asset_id for r in profile.references]
        assets = await self.repository.list_project_assets_by_ids(project_id, ids) if ids else []
        hashes = {a.id: a.sha256 for a in assets}
        return hashes.get

    async def _save_profile(self, entry: StoryBibleEntry, profile: CharacterDnaV2) -> None:
        """Store the profile; in typed mode the entry's reference list is derived from it."""
        if reference_mode(profile) == "typed":
            entry.reference_asset_ids = derived_reference_ids(profile)
        await self._save(entry, {**entry.mutable_attributes, "dna": profile.model_dump(mode="json")})

    async def _save(self, entry: StoryBibleEntry, attributes: dict[str, Any]) -> None:
        if len(json.dumps(attributes, ensure_ascii=False)) > MAX_ATTRIBUTES_CHARS:
            raise ApplicationError(
                422, f"mutable_attributes exceeds {MAX_ATTRIBUTES_CHARS} characters",
                category="dna_too_large", retryable=False,
            )
        # A new dict, so the JSON column registers the change.
        entry.mutable_attributes = attributes
        # An approval can make the character ready (or not), which changes its prompts: recompile in
        # the same transaction, as a Story Bible edit does.
        from muse_orchestrator.application.pipeline_service import PipelineService

        await self.repository.session.flush()
        await PipelineService(self.repository).recompile_project_shots(entry.project_id, commit=False)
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
        profile = refresh(profile, await self._sha_of(project_id, profile))
        await self._save_profile(entry, profile)
        return profile

    async def approve(self, project_id: str, code_name: str, paths: list[str]) -> CharacterDnaV2:
        entry = await self._character(project_id, code_name)
        try:
            profile = approve(self._profile(entry), paths, now=_now())
        except DnaEditError as exc:
            raise ApplicationError(422, str(exc), category="dna_invalid", retryable=False) from exc
        profile = refresh(profile, await self._sha_of(project_id, profile))
        await self._save_profile(entry, profile)
        return profile

    # --- typed references (spec 6.2, 6.7, 14.3; step 1C) ------------------------------------

    async def _references_edit(self, project_id: str, code_name: str, edit: Any) -> CharacterDnaV2:
        entry = await self._character(project_id, code_name)
        profile = self._profile(entry)
        try:
            profile = edit(profile, await self._sha_of(project_id, profile))
        except DnaEditError as exc:
            raise ApplicationError(422, str(exc), category="dna_reference_invalid", retryable=False) from exc
        await self._save_profile(entry, profile)
        return profile

    async def import_legacy_references(self, project_id: str, code_name: str) -> CharacterDnaV2:
        """The entry's version-1 reference ids become ``legacy`` references, order kept (14.3)."""
        entry = await self._character(project_id, code_name)
        ids = list(entry.reference_asset_ids or [])
        return await self._references_edit(
            project_id, code_name, lambda profile, _sha: import_legacy(profile, ids, now=_now())
        )

    async def classify_reference(
        self, project_id: str, code_name: str, asset_id: str, kind: str, *,
        outfit_id: str | None, prop_id: str | None, panels: list[str] | None,
    ) -> CharacterDnaV2:
        return await self._references_edit(project_id, code_name, lambda profile, sha: classify(
            profile, asset_id, kind, sha_of=sha, now=_now(), outfit_id=outfit_id, prop_id=prop_id, panels=panels,
        ))

    async def approve_reference(self, project_id: str, code_name: str, asset_id: str) -> CharacterDnaV2:
        """Approve a candidate. An approved canonical image proposes the visual fields its blind
        description found (source ``canonical``, spec 6.5): stronger sources keep their value and get
        the canonical one as an alternative; the operator approves the rest before any sheet."""
        def edit(profile: CharacterDnaV2, sha: Any) -> CharacterDnaV2:
            profile = approve_reference(profile, asset_id, sha_of=sha, now=_now())
            item = next(r for r in profile.references if r.asset_id == asset_id)
            changes = proposed_from_description(profile, item.description or {}) if item.kind == "canonical" else []
            if changes:
                source = {"type": "canonical", "asset_id": asset_id, "captured_at": _now(),
                          "captured_from": "blind description of the canonical image by the sheet check"}
                profile = refresh(apply_changes(profile, changes, source=source, now=_now()), sha)
            return profile

        return await self._references_edit(project_id, code_name, edit)

    async def confirm_conflict(self, project_id: str, code_name: str, asset_id: str, path: str) -> CharacterDnaV2:
        """The operator confirms a sheet check disagreement: the approved field goes to ``conflict``."""
        return await self._references_edit(
            project_id, code_name, lambda profile, _sha: confirm_conflict(profile, asset_id, path, now=_now())
        )

    async def reject_reference(self, project_id: str, code_name: str, asset_id: str) -> CharacterDnaV2:
        return await self._references_edit(
            project_id, code_name, lambda profile, sha: reject_reference(profile, asset_id, sha_of=sha)
        )

    # --- rules (spec 9.1, step 1D) ------------------------------------------------------------

    async def _rules_edit(self, project_id: str, code_name: str, edit: Any) -> CharacterDnaV2:
        entry = await self._character(project_id, code_name)
        try:
            profile = edit(self._profile(entry))
        except DnaEditError as exc:
            raise ApplicationError(422, str(exc), category="dna_rule_invalid", retryable=False) from exc
        await self._save_profile(entry, profile)
        return profile

    async def propose_rules(self, project_id: str, code_name: str) -> CharacterDnaV2:
        """Proposed rules for the approved critical paths, signature props and outfit fields."""
        return await self._rules_edit(project_id, code_name, lambda p: add_proposed_rules(p, code_name, now=_now()))

    async def put_rules(self, project_id: str, code_name: str, rules: list[dict[str, Any]]) -> CharacterDnaV2:
        return await self._rules_edit(project_id, code_name, lambda p: put_rules(p, rules, now=_now()))

    async def approve_rules(self, project_id: str, code_name: str, rule_ids: list[str]) -> CharacterDnaV2:
        return await self._rules_edit(project_id, code_name, lambda p: approve_rules(p, rule_ids, now=_now()))

    async def delete_rules(self, project_id: str, code_name: str, rule_ids: list[str]) -> CharacterDnaV2:
        return await self._rules_edit(project_id, code_name, lambda p: delete_rules(p, rule_ids, now=_now()))

    @staticmethod
    def reference_mode(profile: CharacterDnaV2) -> str:
        return reference_mode(profile)

    @staticmethod
    def readiness(profile: CharacterDnaV2) -> list[str]:
        return readiness(profile)
