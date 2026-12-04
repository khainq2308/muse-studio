"""Two-stage pilot: blind attribute descriptions (stage A), compared in code with approved vocabularies (stage B).

Colour and side rules use the two stages; presence rules keep the single-stage answers of run.py
(predictions.json). Output: predictions2.json in the same shape.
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

HERE = Path(sys.argv[1])
SHOTS = json.loads((HERE / "shots.json").read_text())
SINGLE = json.loads((HERE / "predictions.json").read_text())
OUT = HERE / "predictions2.json"
ATTRS = ("hair_color", "hair_length", "top", "outer_layer", "bottom", "eye_color", "watch_wrist")

# Stage B: rule -> (attribute, all words that must appear, words that must not appear).
# The vocabularies are the approved boundaries: "navy" is required and "royal" or a plain "blue"
# without "navy" is not navy (operator decision 2026-10-30).
TWO_STAGE = {
    "CONAN_HAIR_COLOR": [("hair_color", ["black"], ["brown"])],
    "CONAN_OUTFIT_TOP": [("outer_layer", ["navy"], ["royal", "light blue", "bright blue", "sky"]),
                         ("top", ["white"], []), ("top", ["red"], [])],
    "CONAN_SHORTS": [("bottom", ["grey|gray"], ["blue"])],
    "RAN_HAIR": [("hair_color", ["brown"], ["blond", "black", "red"]), ("hair_length", ["long"], ["short", "bob"])],
    "RAN_HOODIE": [("top|outer_layer", ["pink"], [])],
    "RAN_EYES": [("eye_color", ["blue|purple|violet"], ["brown", "green"])],
    "YUKA_HAIR": [("hair_color", ["brown|chestnut"], ["black", "blond"]), ("hair_length", ["short|bob|chin"], ["long"])],
    "YUKA_CARDIGAN": [("outer_layer", ["green"], [])],
    "YUKA_EYES": [("eye_color", ["brown|hazel|amber"], ["blue", "green"])],
    "KENJI_HAIR": [("hair_color", ["grey|gray|silver"], ["black", "brown"])],
}
UNSEEN = ("not_visible", "not visible", "unseen", "hidden", "n/a")


def prompt(names: dict[str, str], cast: list[str], refs: list[str]) -> str:
    who = "; ".join(f"{names[c]}" for c in cast)
    return "\n".join([
        "Look at image 1, an anime frame. The next images are reference sheets of the characters, in this order: "
        + "; ".join(f"image {i + 2} = {names[c]}" for i, c in enumerate(refs)) + ".",
        f"For each of these characters, describe ONLY what you can see in image 1: {who}.",
        "Use plain words, no guessing. For anything you cannot see write not_visible; if you see it but cannot "
        "judge it (too small, dark, blurred) write uncertain.",
        "Fields: present (true/false); hair_color; hair_length (short, chin-length bob, shoulder, long to the back, …); "
        "top (garment and colour, e.g. white shirt with red bow tie); outer_layer (jacket, blazer, cardigan, vest, "
        "hoodie and its exact colour shade, e.g. navy, royal blue, moss green); bottom (shorts or trousers and colour); "
        "eye_color; watch_wrist (on which of the character's OWN wrists a watch is: left, right, none, not_visible).",
        'Answer ONLY with JSON: {"characters": [{"name": "...", "present": true, "hair_color": "...", '
        '"hair_length": "...", "top": "...", "outer_layer": "...", "bottom": "...", "eye_color": "...", '
        '"watch_wrist": "..."}]}',
    ])


def decide(rid: str, desc: dict) -> tuple[str, str]:
    seen_parts = []
    if rid == "CONAN_WATCH_LEFT":
        wrist = str(desc.get("watch_wrist", "")).lower()
        seen = f"watch_wrist: {wrist}"
        if any(u in wrist for u in UNSEEN):
            return "not_visible", seen
        if "uncertain" in wrist:
            return "uncertain", seen
        return ("pass" if "left" in wrist else "fail"), seen
    status = "pass"
    for attr, must, must_not in TWO_STAGE[rid]:
        value = " ".join(str(desc.get(a, "")) for a in attr.split("|")).lower()
        seen_parts.append(f"{attr}: {value}")
        if not value.strip() or all(any(u in str(desc.get(a, "")).lower() for u in UNSEEN) for a in attr.split("|")):
            status = "not_visible" if status == "pass" else status
            continue
        if "uncertain" in value and status == "pass":
            status = "uncertain"
            continue
        ok = all(any(w in value for w in alt.split("|")) for alt in must) and not any(w in value for w in must_not)
        if not ok:
            status = "fail"
    return status, "; ".join(seen_parts)[:300]


async def main() -> None:
    done = json.loads(OUT.read_text()) if OUT.exists() else {}
    async with AsyncSessionLocal() as session:
        repo = StudioRepository(session)
        provider = _chat_provider(await repo.get_connection("conn_874fe6e7"))
        entries = {e.code_name: e for e in await repo.list_story_bible_entries("proj_96993063f7")}
        names = {c: e.display_name for c, e in entries.items() if e.entry_type == "character"}
        for shot_id in SHOTS:
            if shot_id in done:
                continue
            shot = await session.get(ShotRecord, shot_id)
            single = SINGLE[shot_id]["result"]["rules"]
            pilot_cast = SINGLE[shot_id]["references_sent"]
            cast = [c for c in shot.subject_codes or [] if any(r["rule_id"].startswith(names[c].split()[0].upper()) for r in single)]
            refs = pilot_cast[:3]
            images = await GenerationQueueService.load_reference_data_uris(
                session, shot, [shot.first_frame_asset_id, *[entries[c].reference_asset_ids[0] for c in refs]])
            content = [{"type": "text", "text": prompt(names, cast, refs)}]
            content += [{"type": "image_url", "image_url": {"url": u}} for u in images]
            described = None
            for attempt in range(3):
                try:
                    reply = await provider.chat_completion([{"role": "user", "content": content}], "muse-chat", timeout=600)
                    described = json.loads(re.search(r"\{.*\}", reply, re.S).group(0))
                    break
                except Exception as exc:  # noqa: BLE001
                    print(f"{shot_id} attempt {attempt + 1}: {exc}", flush=True)
                    await asyncio.sleep(20)
            by_name = {}
            for item in (described or {}).get("characters", []):
                key = str(item.get("name", "")).lower()
                for c in cast:
                    if names[c].split()[0].lower() in key:
                        by_name[c] = item
            rules = []
            for r in single:
                prefix = r["rule_id"].split("_")[0]
                code = next((c for c in cast if names[c].split()[0].upper() == prefix), None)
                if r["rule_id"] in TWO_STAGE or r["rule_id"] == "CONAN_WATCH_LEFT":
                    desc = by_name.get(code, {})
                    if desc and desc.get("present") is False:
                        status, seen = "not_visible", "character not present"
                    else:
                        status, seen = decide(r["rule_id"], desc)
                    rules.append({"rule_id": r["rule_id"], "status": status, "seen": seen, "stage": "two"})
                else:
                    rules.append({**r, "stage": "single"})
            done[shot_id] = {"descriptions": described, "result": {"rules": rules}}
            OUT.write_text(json.dumps(done, ensure_ascii=False, indent=1))
            print(shot_id, [f"{x['rule_id']}={x['status']}" for x in rules if x["stage"] == "two"], flush=True)
        await session.rollback()


asyncio.run(main())
