"""Character DNA version 2 endpoints (docs/CHARACTER_DNA_SPEC.md, steps 1A, 1C and 1D)."""
from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from muse_orchestrator.api.dependencies import get_character_dna_service
from muse_orchestrator.api.pipeline import JsonValue
from muse_orchestrator.application.character_dna_service import CharacterDnaService
from muse_orchestrator.core.security import verify_single_admin
from muse_orchestrator.services.character_dna import CharacterDnaV2

router = APIRouter(
    prefix="/api/v1/projects/{project_id}/story-bible/{code_name}/dna", tags=["Character DNA"]
)


class CharacterDnaOut(BaseModel):
    code_name: str
    # 1 = the seven free-text fields; 2 = the structured profile.
    schema_version: Literal[1, 2]
    # The version-2 profile (docs/CHARACTER_DNA_SPEC.md section 3); null for version 1.
    profile: dict[str, JsonValue] | None
    # Unmet readiness items (spec 13.1); empty means ready. Null for version 1.
    readiness: list[str] | None
    # legacy: the entry's reference_asset_ids is authoritative; typed: it is derived from the
    # approved references (spec 6.7). Null for version 1.
    reference_mode: Literal["legacy", "typed"] | None = None
    # True when the profile was only computed (upgrade dry run) and not stored.
    dry_run: bool = False


class DnaUpgradeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Default: show the profile that would be written, write nothing.
    dry_run: bool = True


class DnaChangeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: Annotated[str, Field(min_length=1, max_length=200)]
    value: JsonValue
    # The part of the source that supports this value.
    quote: Annotated[str, Field(max_length=1000)] = ""


class DnaSourceIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["operator", "canonical", "script", "wiki", "ai"]
    channel: Literal["studio", "prompt", "script_edit"] | None = None
    quote: Annotated[str, Field(max_length=2000)] = ""
    url: Annotated[str, Field(max_length=500)] | None = None
    asset_id: Annotated[str, Field(max_length=64)] | None = None
    revision_id: Annotated[str, Field(max_length=64)] | None = None
    line: int | None = Field(default=None, ge=1)
    model_id: Annotated[str, Field(max_length=128)] | None = None
    note: Annotated[str, Field(max_length=600)] = ""
    # Only from a stored record; null when the statement's time is not verified.
    stated_at: Annotated[str, Field(max_length=40)] | None = None
    captured_at: Annotated[str, Field(min_length=10, max_length=40)]
    captured_from: Annotated[str, Field(max_length=600)] = ""


class DnaFieldsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changes: list[DnaChangeIn] = Field(min_length=1, max_length=60)
    # Null: the operator typed the values in the Studio, so they are approved. With a source (an
    # operator prompt, a wiki page, a script) they are proposed (spec 5.2).
    source: DnaSourceIn | None = None


class DnaReferenceClassifyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["canonical", "face_sheet", "turnaround", "prop_sheet"]
    outfit_id: Annotated[str, Field(pattern=r"^[a-z0-9_]+$", max_length=64)] | None = None    # turnaround
    prop_id: Annotated[str, Field(pattern=r"^[a-z0-9_]+$", max_length=64)] | None = None      # prop_sheet
    # face_sheet: the views it shows, named by the anatomical side (D46).
    panels: list[Literal["front", "left_three_quarter", "right_three_quarter", "left_profile", "right_profile"]] | None = None


class DnaConflictIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # An approved field the reference's sheet check found contradicted (spec 9.5).
    path: Annotated[str, Field(min_length=1, max_length=200)]


class DnaApproveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    paths: list[Annotated[str, Field(min_length=1, max_length=200)]] = Field(min_length=1, max_length=100)


class DnaRulesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Rules in the shape of spec 9.1 (validated against the profile); written by the operator, so
    # stored approved.
    rules: list[dict[str, JsonValue]] = Field(min_length=1, max_length=40)


class DnaRuleIdsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rule_ids: list[Annotated[str, Field(pattern=r"^[A-Z0-9_]{2,64}$")]] = Field(min_length=1, max_length=40)


def _out(code_name: str, profile: CharacterDnaV2 | None, *, dry_run: bool = False) -> dict[str, Any]:
    if profile is None:
        return {"code_name": code_name, "schema_version": 1, "profile": None, "readiness": None, "dry_run": dry_run}
    return {
        "code_name": code_name, "schema_version": 2, "profile": profile.model_dump(mode="json"),
        "readiness": CharacterDnaService.readiness(profile), "dry_run": dry_run,
        "reference_mode": CharacterDnaService.reference_mode(profile),
    }


@router.get("", response_model=CharacterDnaOut)
async def get_character_dna(
    project_id: str, code_name: str, service: CharacterDnaService = Depends(get_character_dna_service)
) -> dict[str, Any]:
    _entry, profile = await service.get(project_id, code_name)
    return _out(code_name, profile)


@router.post("/upgrade", response_model=CharacterDnaOut)
async def upgrade_character_dna(
    project_id: str,
    code_name: str,
    payload: DnaUpgradeIn,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    profile = await service.upgrade(project_id, code_name, dry_run=payload.dry_run)
    return _out(code_name, profile, dry_run=payload.dry_run)


@router.post("/fields", response_model=CharacterDnaOut)
async def change_character_dna_fields(
    project_id: str,
    code_name: str,
    payload: DnaFieldsIn,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    source = payload.source.model_dump(exclude_none=True) if payload.source else None
    profile = await service.change(
        project_id, code_name, [c.model_dump() for c in payload.changes], source
    )
    return _out(code_name, profile)


@router.post("/approve", response_model=CharacterDnaOut)
async def approve_character_dna_fields(
    project_id: str,
    code_name: str,
    payload: DnaApproveIn,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    profile = await service.approve(project_id, code_name, list(payload.paths))
    return _out(code_name, profile)


@router.post("/references/import-legacy", response_model=CharacterDnaOut)
async def import_legacy_references(
    project_id: str,
    code_name: str,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    """The entry's reference images become ``legacy`` references, order kept (spec 14.3)."""
    return _out(code_name, await service.import_legacy_references(project_id, code_name))


@router.post("/references/{asset_id}/classify", response_model=CharacterDnaOut)
async def classify_character_reference(
    project_id: str,
    code_name: str,
    asset_id: str,
    payload: DnaReferenceClassifyIn,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    """The operator classifies a legacy reference after the bootstrap checklist (spec 6.5)."""
    profile = await service.classify_reference(
        project_id, code_name, asset_id, payload.kind,
        outfit_id=payload.outfit_id, prop_id=payload.prop_id, panels=payload.panels,
    )
    return _out(code_name, profile)


@router.post("/references/{asset_id}/approve", response_model=CharacterDnaOut)
async def approve_character_reference(
    project_id: str,
    code_name: str,
    asset_id: str,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    """Approve a candidate, or re-approve a reference that needs revalidation."""
    return _out(code_name, await service.approve_reference(project_id, code_name, asset_id))


@router.post("/references/{asset_id}/reject", response_model=CharacterDnaOut)
async def reject_character_reference(
    project_id: str,
    code_name: str,
    asset_id: str,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    return _out(code_name, await service.reject_reference(project_id, code_name, asset_id))


@router.post("/references/{asset_id}/conflicts", response_model=CharacterDnaOut)
async def confirm_character_reference_conflict(
    project_id: str,
    code_name: str,
    asset_id: str,
    payload: DnaConflictIn,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    """Confirm a disagreement the sheet check reported (advisory until confirmed, D21): the approved
    field becomes ``conflict`` and leaves prompts until an edit resolves it."""
    return _out(code_name, await service.confirm_conflict(project_id, code_name, asset_id, payload.path))


# --- rules (spec 9.1, step 1D) -------------------------------------------------------------------

@router.post("/rules/propose", response_model=CharacterDnaOut)
async def propose_character_rules(
    project_id: str,
    code_name: str,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    """Proposed rules for the approved critical paths, signature props and outfit fields that have
    none yet; the operator approves each."""
    return _out(code_name, await service.propose_rules(project_id, code_name))


@router.post("/rules", response_model=CharacterDnaOut)
async def put_character_rules(
    project_id: str,
    code_name: str,
    payload: DnaRulesIn,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    """Add or replace rules by id."""
    return _out(code_name, await service.put_rules(project_id, code_name, [dict(r) for r in payload.rules]))


@router.post("/rules/approve", response_model=CharacterDnaOut)
async def approve_character_rules(
    project_id: str,
    code_name: str,
    payload: DnaRuleIdsIn,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    return _out(code_name, await service.approve_rules(project_id, code_name, list(payload.rule_ids)))


@router.post("/rules/delete", response_model=CharacterDnaOut)
async def delete_character_rules(
    project_id: str,
    code_name: str,
    payload: DnaRuleIdsIn,
    service: CharacterDnaService = Depends(get_character_dna_service),
    actor: str = Depends(verify_single_admin),
) -> dict[str, Any]:
    return _out(code_name, await service.delete_rules(project_id, code_name, list(payload.rule_ids)))
