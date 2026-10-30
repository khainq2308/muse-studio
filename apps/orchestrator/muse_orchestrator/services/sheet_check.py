"""Sheet check and canonical description (docs/CHARACTER_DNA_SPEC.md 6.5, 9.5; step 1C).

Two stages, as the QC reliability pilot decided (docs/evidence/muse2api/2026-10-30-qc-reliability-pilot.md):
told the expected value, the vision model confirmed it (65% of real failures missed); described blind
and compared afterwards, it missed 8–10%.

- **Stage A, blind description:** the model sees one image and describes the character's visible
  attributes, with no expected value in the prompt.
- **Stage B, comparison of texts:** a text-only prompt compares each approved value (and the canonical
  image's description) with what was described, attribute by attribute, strict about colour shades.

The result is **advisory** (D21, 9.3): its disagreements are "unconfirmed" until the operator confirms
one, which sets that field to ``conflict``. Pure: callers send the prompts and pass the replies.
"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any

from muse_orchestrator.services.character_dna import CharacterDnaV2, approved_values

# Description key -> what to describe, and the profile path it is compared with ("{outfit}" is the
# outfit the sheet shows, else the active one).
DESCRIBED: dict[str, tuple[str, str]] = {
    "hair_color": ("the hair colour (exact shade)", "hair.color"),
    "hair_length": ("the hair length", "hair.length"),
    "hair_style": ("the hairstyle (shape, bangs, strands that stick out)", "hair.style"),
    "eye_color": ("the eye colour (exact shade)", "face.eyes.color"),
    "eye_shape": ("the eye shape and size", "face.eyes.shape"),
    "face": ("the face shape and its notable features", "face.signature"),
    "skin_tone": ("the skin tone", "physical.skin_tone"),
    "outfit_upper": ("the shirt and anything at the neck (tie, bow tie) with colours", "outfits.{outfit}.upper"),
    "outfit_outerwear": ("the jacket, blazer, cardigan or vest with its exact colour shade", "outfits.{outfit}.outerwear"),
    "outfit_lower": ("the trousers, shorts or skirt with its exact colour shade", "outfits.{outfit}.lower"),
    "outfit_footwear": ("the shoes and socks with colours", "outfits.{outfit}.footwear"),
}
_JSON = re.compile(r"\{.*\}", re.DOTALL)


def describe_prompt() -> str:
    fields = "; ".join(f"{key}: {what}" for key, (what, _path) in DESCRIBED.items())
    keys = ", ".join(f'"{k}": "..."' for k in DESCRIBED)
    return (
        "Look at this image of an anime character (a design or a reference sheet). Describe ONLY what you can "
        "see, in plain words and exact colour shades (for example navy, royal blue, light blue), without guessing. "
        "If several views show different things, say so. For anything not shown write not_visible.\n"
        f"Fields: {fields}; props: glasses, a watch (on which of the character's OWN wrists), anything else carried "
        "or worn.\n"
        f'Answer ONLY with JSON: {{{keys}, "props": "..."}}'
    )


def parse_description(reply: str) -> dict[str, str]:
    """The description object of a reply; raises ValueError when there is none."""
    match = _JSON.search(reply or "")
    if match is None:
        raise ValueError("no JSON object in the description")
    data = json.loads(match.group(0))
    if not isinstance(data, Mapping):
        raise ValueError("the description is not an object")
    return {str(k): " ".join(str(v).split())[:300] for k, v in data.items() if k in DESCRIBED or k == "props"}


def comparison_pairs(
    profile: CharacterDnaV2, description: Mapping[str, str], outfit_id: str | None,
    canonical: Mapping[str, str] | None = None,
) -> list[dict[str, str]]:
    """``{key, path, expected, seen, against}`` to compare: each approved value the image should show,
    and, for a sheet, the canonical image's description of the same attribute."""
    a = approved_values(profile)
    outfit = outfit_id or profile.active_outfit_id
    pairs: list[dict[str, str]] = []
    for key, (_what, template) in DESCRIBED.items():
        seen = description.get(key, "")
        if not seen or seen.lower() == "not_visible":
            continue
        path = template.format(outfit=outfit)
        if path in a and str(a[path]).strip():
            pairs.append({"key": key, "path": path, "expected": str(a[path]), "seen": seen, "against": "approved"})
        if canonical and canonical.get(key) and canonical[key].lower() != "not_visible":
            pairs.append({"key": key, "path": path, "expected": canonical[key], "seen": seen, "against": "canonical"})
    return pairs


def compare_prompt(pairs: list[dict[str, str]], *, omissions_match: bool = False) -> str:
    """Text only: no image, so nothing but the two texts leads the answer. ``omissions_match``: an
    expected feature the description does not mention is no mismatch (a frame check judges what a
    blind description contradicts, spec 9.2)."""
    items = "\n".join(f'{i}. expected: "{p["expected"]}" | described: "{p["seen"]}"' for i, p in enumerate(pairs, 1))
    omission = (" An expected feature the description does not mention is NOT a mismatch: match is false only when "
                "the description contradicts the expected text." if omissions_match else "")
    return (
        "Compare each pair of texts about the same attribute of a cartoon character: does the described value "
        "match the expected one? Be strict about colour shades (navy is not royal blue, black is not dark brown) "
        "and about clear differences of shape or item; ignore wording, word order and extra detail that does not "
        f"contradict.{omission}\n"
        f"{items}\n"
        'Answer ONLY with JSON: {"results": [{"n": 1, "match": true|false, "why": "..."}]}'
    )


def parse_comparison(reply: str, pairs: list[dict[str, str]]) -> list[dict[str, str]]:
    """The disagreements: the pairs the comparison says do not match (``why`` added)."""
    match = _JSON.search(reply or "")
    if match is None:
        raise ValueError("no JSON object in the comparison")
    results = json.loads(match.group(0)).get("results")
    if not isinstance(results, list):
        raise ValueError("the comparison has no results")
    disagreements = []
    for item in results:
        if not isinstance(item, Mapping) or item.get("match") is not False:
            continue
        n = item.get("n")
        if isinstance(n, int) and 1 <= n <= len(pairs):
            disagreements.append({**pairs[n - 1], "why": " ".join(str(item.get("why") or "").split())[:300]})
    return disagreements


def proposed_from_description(profile: CharacterDnaV2, description: Mapping[str, str]) -> list[dict[str, Any]]:
    """Changes proposing the canonical image's described values for its active outfit and look (6.5)."""
    changes = []
    for key, (_what, template) in DESCRIBED.items():
        seen = description.get(key, "")
        if not seen or seen.lower() in ("not_visible", "uncertain"):
            continue
        changes.append({"path": template.format(outfit=profile.active_outfit_id), "value": seen,
                        "quote": f"canonical image, {key}: {seen}"})
    return changes
