"""QC reliability pilot: the model's per-rule answers on the 30 Conan v3 frames (spec 11, D32).

Read-only on the database; predictions go to a JSON file. A person labels the same frames
separately (label.html); compare.py measures false positives and negatives.
"""
import asyncio
import json
import re
import sys
from pathlib import Path

from muse_orchestrator.application.script_normalization_service import _chat_provider
from muse_orchestrator.core.database import AsyncSessionLocal
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ShotRecord
from muse_orchestrator.services.generation_queue import GenerationQueueService

PROJECT, CONNECTION = "proj_96993063f7", "conn_874fe6e7"
HERE = Path(sys.argv[1])
RULES = json.loads((HERE / "rules.json").read_text())
SHOTS = json.loads((HERE / "shots.json").read_text())
OUT = HERE / "predictions.json"
STATUSES = ("pass", "fail", "uncertain", "not_visible", "not_applicable")


def prompt(names: dict[str, str], cast: list[str], refs: list[str]) -> str:
    lines = [
        "You check one AI-generated anime frame for character identity. Judge ONLY what you can see in image 1.",
        "Image 1 is the frame." + ("" if not refs else " The next images are reference sheets, in this order: "
                                    + "; ".join(f"image {i + 2} = {names[c]}" for i, c in enumerate(refs)) + "."),
        "Characters planned in this shot: " + ", ".join(names.get(c, c) for c in cast) + ".",
        "First list every person you see in image 1, with the planned character they are, or 'unknown'.",
        "Then judge each rule. Statuses:",
        "- pass: the rule's region is visible, clear, and matches the expected look;",
        "- fail: the region is visible, clear, and contradicts it (write exactly what you see);",
        "- uncertain: visible but too small, blurred or lit to judge;",
        "- not_visible: the region is not shown (out of frame, hidden, turned away, the character absent);",
        "- not_applicable: the rule's own condition does not hold in this frame (for example the comparison character is absent).",
        "Rules:",
    ]
    for code in cast:
        for rule in RULES.get(code, []):
            lines.append(f"[{rule['rule_id']}] {names[code]}: {rule['expected']}. Forbidden: {'; '.join(rule['forbidden'])}. "
                         f"Judge on: {', '.join(rule['visible_when'])}.")
    lines.append(
        'Answer ONLY with JSON: {"people_seen": [{"description": "...", "character": "<name or unknown>"}], '
        '"rules": [{"rule_id": "...", "status": "pass|fail|uncertain|not_visible|not_applicable", '
        '"seen": "what you see in that region", "regions_seen": ["face", "hair_front", "hair_back", "upper_body", '
        '"lower_body", "left_wrist", "right_wrist", "full_body"]}]}. One entry per rule.'
    )
    return "\n".join(lines)


def normalise(raw: dict, rule_ids: list[str]) -> dict:
    by_id = {r.get("rule_id"): r for r in raw.get("rules", []) if isinstance(r, dict)}
    rules = []
    for rid in rule_ids:
        r = by_id.get(rid, {})
        status = str(r.get("status", "")).strip().lower()
        seen = str(r.get("seen", "")).strip()
        if status not in STATUSES:
            status = "uncertain"
        if status == "fail" and not seen:
            status = "uncertain"  # spec 9.3: a fail without what was seen is not evidence
        rules.append({"rule_id": rid, "status": status, "seen": seen[:300], "answered": rid in by_id})
    return {"people_seen": raw.get("people_seen", []), "rules": rules}


async def main() -> None:
    done = json.loads(OUT.read_text()) if OUT.exists() else {}
    async with AsyncSessionLocal() as session:
        repo = StudioRepository(session)
        provider = _chat_provider(await repo.get_connection(CONNECTION))
        entries = {e.code_name: e for e in await repo.list_story_bible_entries(PROJECT)}
        names = {c: e.display_name for c, e in entries.items() if e.entry_type == "character"}
        for shot_id in SHOTS:
            if shot_id in done:
                continue
            shot = await session.get(ShotRecord, shot_id)
            cast = [c for c in shot.subject_codes or [] if c in RULES]
            refs = [c for c in cast if entries[c].reference_asset_ids][:3]
            images = await GenerationQueueService.load_reference_data_uris(
                session, shot, [shot.first_frame_asset_id, *[entries[c].reference_asset_ids[0] for c in refs]])
            content = [{"type": "text", "text": prompt(names, [*cast, *[c for c in shot.subject_codes if c not in RULES]], refs)}]
            content += [{"type": "image_url", "image_url": {"url": u}} for u in images]
            rule_ids = [r["rule_id"] for c in cast for r in RULES[c]]
            result = None
            for attempt in range(3):
                try:
                    reply = await provider.chat_completion([{"role": "user", "content": content}], "muse-chat", timeout=600)
                    match = re.search(r"\{.*\}", reply or "", re.S)
                    if not match:
                        raise ValueError("no JSON in reply")
                    result = normalise(json.loads(match.group(0)), rule_ids)
                    break
                except Exception as exc:  # noqa: BLE001
                    print(f"{shot_id} attempt {attempt + 1}: {exc}", flush=True)
                    await asyncio.sleep(20)
            done[shot_id] = {"frame_asset_id": shot.first_frame_asset_id, "cast": shot.subject_codes,
                             "references_sent": refs, "result": result}
            OUT.write_text(json.dumps(done, ensure_ascii=False, indent=1))
            statuses = [r["status"] for r in (result or {}).get("rules", [])]
            print(f"{shot_id}: {len(statuses)} rules {dict((s, statuses.count(s)) for s in set(statuses))}", flush=True)
        await session.rollback()


asyncio.run(main())
