"""Typed reference images of a Character DNA version-2 profile (spec 6.2, 6.7, 7, 14.3; step 1C).

- **Legacy mode** (an entry not migrated yet, or still using a version-1 image): the entry's
  ``reference_asset_ids`` is authoritative and untouched.
- **Migration:** the legacy ids become ``legacy`` references (approved, order kept); the operator
  classifies each one (``canonical``, ``face_sheet``, ``turnaround``, ``prop_sheet``) or rejects it.
- **Typed mode:** once no approved legacy item is left and at least one typed reference is approved,
  ``references[]`` is authoritative and ``reference_asset_ids`` is derived from it on every write,
  approved items only, in a fixed order. Nothing derives the list from an empty or partial migration.
- **Fingerprints:** each approved typed reference stores the fingerprint of the inputs it was approved
  against; when the recomputed one differs it becomes ``needs_revalidation`` (spec 7).

Pure: callers pass ``sha_of`` (asset id -> SHA-256 of its file) and ``now``.
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Mapping, Sequence
from typing import Any, Literal

from muse_orchestrator.services.character_dna import (
    CharacterDnaV2,
    DnaEditError,
    Reference,
    approved_values,
    compute_fingerprints,
)

ShaOf = Callable[[str], str | None]
TYPED_KINDS = ("canonical", "face_sheet", "turnaround", "prop_sheet")


def _digest(values: Mapping[str, Any]) -> str:
    blob = json.dumps(dict(values), sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(blob.encode("utf-8")).hexdigest()


# --- mode and derived list (6.7) -----------------------------------------------------------------

def reference_mode(profile: CharacterDnaV2) -> Literal["legacy", "typed"]:
    refs = profile.references
    if any(r.kind == "legacy" and r.status == "approved" for r in refs):
        return "legacy"
    if not any(r.kind in TYPED_KINDS and r.status == "approved" for r in refs):
        return "legacy"  # never derive the list from an empty or partial migration
    return "typed"


def derived_reference_ids(profile: CharacterDnaV2) -> list[str]:
    """Approved references only: active turnaround, face sheet, canonical, other turnarounds, prop
    sheets. Group sheets belong to several characters and are selected per shot, never listed."""
    approved = [r for r in profile.references if r.status == "approved"]
    active = profile.active_outfit_id

    def rank(r: Reference) -> int:
        if r.kind == "turnaround" and r.outfit_id == active:
            return 0
        return {"face_sheet": 1, "canonical": 2, "turnaround": 3, "prop_sheet": 4}.get(r.kind, 9)

    return [r.asset_id for r in sorted(approved, key=rank) if rank(r) < 9]


# --- fingerprints (7) ----------------------------------------------------------------------------

def canonical_identity(profile: CharacterDnaV2, sha_of: ShaOf) -> str | None:
    """The approved canonical image's file hash and the canonical revision."""
    canonical = next((r for r in profile.references if r.kind == "canonical" and r.status == "approved"), None)
    if canonical is None:
        return None
    return f"{sha_of(canonical.asset_id) or 'missing'}#r{profile.versions.canonical_revision}"


_FACE_SHEET_PATHS = ("hair.color", "hair.style", "hair.bangs", "hair.signature_strands",
                     "hair.views.front", "hair.views.three_quarter", "hair.views.profile", "physical.skin_tone")


def expected_fingerprint(profile: CharacterDnaV2, ref: Reference, sha_of: ShaOf) -> str | None:
    """The fingerprint ``ref`` would have now; None for kinds without one (legacy, group in 1C)."""
    a = approved_values(profile)
    identity = canonical_identity(profile, sha_of)
    if ref.kind == "canonical":
        return f"{sha_of(ref.asset_id) or 'missing'}#r{profile.versions.canonical_revision}"[:80]
    if ref.kind == "face_sheet":
        face_props = {
            f"signature_props.{p.id}" for p in profile.signature_props
            if p.ownership == "always_owned" and p.default_anchor.body_part in ("face", "head")
        }
        values = {p: v for p, v in a.items() if p.startswith("face.") or p in _FACE_SHEET_PATHS or p in face_props}
        return _digest({"canonical": identity, "values": values})
    if ref.kind == "turnaround":
        prints = compute_fingerprints(profile)
        return _digest({"canonical": identity, "visual": prints.visual,
                        "outfit": prints.outfits.get(ref.outfit_id or "")})
    if ref.kind == "prop_sheet":
        prop = next((p for p in profile.signature_props if p.id == ref.prop_id), None)
        return _digest({"description": prop.description if prop else None, "version": prop.version if prop else None})
    return None


def refresh(profile: CharacterDnaV2, sha_of: ShaOf) -> CharacterDnaV2:
    """Approved typed references whose inputs changed become ``needs_revalidation`` (spec 7)."""
    data = profile.model_dump(mode="json")
    changed = False
    for item in data["references"]:
        if item["status"] != "approved" or item["kind"] not in TYPED_KINDS:
            continue
        expected = expected_fingerprint(profile, Reference.model_validate(item), sha_of)
        if expected is not None and item.get("fingerprint") != expected:
            item["status"] = "needs_revalidation"
            changed = True
    return CharacterDnaV2.model_validate(data) if changed else profile


# --- operations (14.3) ---------------------------------------------------------------------------

def _find(data: dict[str, Any], asset_id: str) -> dict[str, Any]:
    item = next((r for r in data["references"] if r["asset_id"] == asset_id), None)
    if item is None:
        raise DnaEditError(f"'{asset_id}' is not a reference of this character")
    return item


def _validated(data: dict[str, Any]) -> CharacterDnaV2:
    # A rejected image keeps only its status: its description and check are no use any more, and the
    # profile must stay within the Story Bible's attribute size (Conan, 2026-10-31).
    for item in data.get("references") or []:
        if item.get("status") == "rejected":
            item["description"] = None
            item["check"] = None
    try:
        return CharacterDnaV2.model_validate(data)
    except ValueError as exc:
        errors = getattr(exc, "errors", None)
        message = errors()[0].get("msg") if callable(errors) else str(exc)
        raise DnaEditError(str(message)) from exc


def import_legacy(profile: CharacterDnaV2, asset_ids: Sequence[str], *, now: str) -> CharacterDnaV2:
    """Each version-1 reference id becomes a ``legacy`` reference, approved, order kept (14.3 step 1)."""
    if profile.references:
        raise DnaEditError("the references were already imported")
    if not asset_ids:
        raise DnaEditError("the entry has no reference image to import")
    data = profile.model_dump(mode="json")
    data["references"] = [
        {"asset_id": a, "kind": "legacy", "status": "approved", "created_at": now, "approved_at": now}
        for a in dict.fromkeys(asset_ids)
    ]
    return _validated(data)


def _approve_item(data: dict[str, Any], item: dict[str, Any], sha_of: ShaOf, now: str) -> None:
    """Approve ``item``; the approved reference it replaces in the same slot is rejected. Replacing the
    canonical image raises the canonical revision, which outdates every sheet derived from it."""
    slot = (item["kind"], item.get("outfit_id") or item.get("prop_id"))
    for other in data["references"]:
        if other is item or other["status"] not in ("approved", "needs_revalidation"):
            continue
        if other["kind"] in TYPED_KINDS and (other["kind"], other.get("outfit_id") or other.get("prop_id")) == slot:
            other["status"] = "rejected"
            if item["kind"] == "canonical":
                data["versions"]["canonical_revision"] += 1
    item["status"], item["approved_at"] = "approved", now
    candidate = CharacterDnaV2.model_validate(data)
    item["fingerprint"] = expected_fingerprint(candidate, Reference.model_validate(item), sha_of)


def classify(
    profile: CharacterDnaV2, asset_id: str, kind: str, *, sha_of: ShaOf, now: str,
    outfit_id: str | None = None, prop_id: str | None = None, panels: Sequence[str] | None = None,
) -> CharacterDnaV2:
    """The operator classifies a legacy reference after the bootstrap checklist (6.5); it is approved."""
    if kind not in TYPED_KINDS:
        raise DnaEditError(f"a reference is classified as one of {', '.join(TYPED_KINDS)}")
    data = profile.model_dump(mode="json")
    item = _find(data, asset_id)
    if item["kind"] != "legacy":
        raise DnaEditError(f"'{asset_id}' is already classified as {item['kind']}")
    item.update({"kind": kind, "status": "candidate", "outfit_id": outfit_id, "prop_id": prop_id,
                 "panels": list(panels) if panels else None, "fingerprint": None})
    _validated(data)  # the kind's own fields first
    _approve_item(data, item, sha_of, now)
    return refresh(_validated(data), sha_of)


def add_candidate(
    profile: CharacterDnaV2, asset_id: str, kind: str, *, now: str, outfit_id: str | None = None,
    prop_id: str | None = None, panels: Sequence[str] | None = None, members: Sequence[str] | None = None,
) -> CharacterDnaV2:
    """A new image waiting for the operator (a generated sheet, or an unclassified image as ``legacy``)."""
    data = profile.model_dump(mode="json")
    data["references"].append({
        "asset_id": asset_id, "kind": kind, "status": "candidate", "outfit_id": outfit_id, "prop_id": prop_id,
        "panels": list(panels) if panels else None, "members": list(members) if members else None,
        "created_at": now,
    })
    return _validated(data)


def approve_reference(profile: CharacterDnaV2, asset_id: str, *, sha_of: ShaOf, now: str) -> CharacterDnaV2:
    """The operator approves a candidate, or re-approves a sheet after its check (needs_revalidation)."""
    data = profile.model_dump(mode="json")
    item = _find(data, asset_id)
    if item["kind"] == "legacy":
        raise DnaEditError(f"'{asset_id}' is unclassified: classify it instead")
    if item["status"] not in ("candidate", "needs_revalidation"):
        raise DnaEditError(f"'{asset_id}' is {item['status']}")
    _approve_item(data, item, sha_of, now)
    return refresh(_validated(data), sha_of)


def reject_reference(profile: CharacterDnaV2, asset_id: str, *, sha_of: ShaOf) -> CharacterDnaV2:
    data = profile.model_dump(mode="json")
    item = _find(data, asset_id)
    item["status"] = "rejected"
    return refresh(_validated(data), sha_of)


def remove_asset(profile: CharacterDnaV2, asset_id: str, *, sha_of: ShaOf) -> CharacterDnaV2:
    """The asset was deleted: its reference goes (a deleted canonical outdates the sheets)."""
    data = profile.model_dump(mode="json")
    data["references"] = [r for r in data["references"] if r["asset_id"] != asset_id]
    return refresh(_validated(data), sha_of)


# --- asset ids inside a profile (duplication, restore; 14.3 step 3) --------------------------------

def profile_asset_ids(attributes: Mapping[str, Any] | None) -> list[str]:
    """Every asset id a stored profile names: its references and its canonical sources."""
    dna = (attributes or {}).get("dna")
    if not isinstance(dna, Mapping):
        return []
    ids = [r.get("asset_id") for r in dna.get("references") or [] if isinstance(r, Mapping)]
    ids += [s.get("asset_id") for s in (dna.get("sources") or {}).values() if isinstance(s, Mapping)]
    return [i for i in dict.fromkeys(ids) if isinstance(i, str) and i]


def remap_profile_assets(attributes: Any, asset_map: Mapping[str, str]) -> Any:
    """A copy of ``mutable_attributes`` with the profile's asset ids mapped; references to assets that
    were not copied are dropped, as ``reference_asset_ids`` drops them."""
    if not isinstance(attributes, Mapping) or not isinstance(attributes.get("dna"), Mapping):
        return attributes
    dna = json.loads(json.dumps(attributes["dna"]))
    dna["references"] = [
        {**r, "asset_id": asset_map[r["asset_id"]]}
        for r in dna.get("references") or [] if isinstance(r, Mapping) and r.get("asset_id") in asset_map
    ]
    for source in (dna.get("sources") or {}).values():
        if isinstance(source, dict) and source.get("asset_id"):
            source["asset_id"] = asset_map.get(source["asset_id"], source["asset_id"])
    return {**attributes, "dna": dna}


# --- stored entries ------------------------------------------------------------------------------

def stored_profile(attributes: Mapping[str, Any] | None) -> CharacterDnaV2 | None:
    dna = (attributes or {}).get("dna")
    if not isinstance(dna, Mapping) or dna.get("schema_version") != 2:
        return None
    try:
        return CharacterDnaV2.model_validate(dna)
    except ValueError:
        return None


def typed_reference_mode(attributes: Mapping[str, Any] | None) -> bool:
    """The stored entry's reference list is derived (typed mode): nothing else may write it."""
    profile = stored_profile(attributes)
    return profile is not None and reference_mode(profile) == "typed"


def migrating(attributes: Mapping[str, Any] | None) -> bool:
    """The entry's references were imported: new images join ``references[]``, not the id list."""
    profile = stored_profile(attributes)
    return profile is not None and bool(profile.references)



# --- sheet check (9.5) ---------------------------------------------------------------------------

def record_check(
    profile: CharacterDnaV2, asset_id: str, *, description: Mapping[str, str] | None,
    disagreements: Sequence[Mapping[str, str]], model_id: str, now: str, error: str | None = None,
) -> CharacterDnaV2:
    """Store the sheet check's description and advisory disagreements on the reference (unconfirmed)."""
    data = profile.model_dump(mode="json")
    item = _find(data, asset_id)
    if description is not None:
        item["description"] = dict(description)
    item["check"] = {
        "checked_at": now, "model_id": model_id,
        "disagreements": [{k: str(v)[:160] for k, v in d.items()} for d in disagreements][:12],
        **({"error": error[:300]} if error else {}),
    }
    return _validated(data)


def confirm_conflict(profile: CharacterDnaV2, asset_id: str, path: str, *, now: str) -> CharacterDnaV2:
    """The operator confirms a disagreement of the sheet check on an approved field: the field goes to
    ``conflict`` until an edit resolves it (spec 9.5; the check alone never does this, D21)."""
    data = profile.model_dump(mode="json")
    item = _find(data, asset_id)
    listed = {d.get("path") for d in (item.get("check") or {}).get("disagreements", []) if d.get("against") == "approved"}
    if path not in listed:
        raise DnaEditError(f"the check of '{asset_id}' lists no disagreement on '{path}'")
    record = data["provenance"].get(path)
    if record is None or record["status"] != "approved":
        raise DnaEditError(f"'{path}' is not an approved field")
    record["status"] = "conflict"
    record["note"] = f"contradicted by {asset_id} (confirmed by the operator)"
    data["history"].append({"path": path, "before": None, "after": None, "status": "conflict",
                            "source_id": record.get("source_id"), "at": now})
    data["history"] = data["history"][-50:]
    return _validated(data)
