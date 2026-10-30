"""Two-stage pilot, revised: frame-only descriptions, two independent calls, agreement on critical rules.

Changes from run2.py (docs/evidence/muse2api/2026-10-30-qc-reliability-pilot.md, consequences 2-3):
- stage A sees the frame only, no reference sheet; characters are identified by age and sex, never
  by an attribute a colour or side rule checks;
- stage A runs twice, independently, on every frame (calls "a" and "b");
- a critical two-stage rule passes only when both calls pass; a disagreement is `uncertain`;
  other two-stage rules use call "a" alone.
Presence and proportion rules keep the single-stage answers of run.py. Output: predictions3.json.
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
RULES = {r["rule_id"]: r for rs in json.loads((HERE / "rules.json").read_text()).values() for r in rs}
OUT = HERE / "predictions3.json"

# Who is who, without any value a two-stage rule checks (glasses is a single-stage presence rule).
WHO = {
    "char_conan_edogawa": "Conan: a small boy about 7 years old who wears glasses",
    "char_ran_mori": "Ran: a teenage girl of high-school age, about 17",
    "char_yuka_kobayashi": "Yuka: a young woman in her mid-20s",
    "char_kenji_yamada": "Kenji: a man in his late 50s",
}

# Stage B vocabularies, unchanged from run2.py.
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


def prompt(cast: list[str]) -> str:
    return "\n".join([
        "Look at this anime frame. These people may be in it: " + "; ".join(WHO[c] for c in cast) + ".",
        "For each of them, describe ONLY what you can see in this frame. Use plain words, no guessing. For anything "
        "you cannot see write not_visible; if you see it but cannot judge it (too small, dark, blurred) write "
        "uncertain. If you cannot tell which person is which, set present to \"uncertain\".",
        "Fields: present (true, false or \"uncertain\"); hair_color; hair_length (short, chin-length bob, shoulder, "
        "long to the back, …); top (garment and colour); outer_layer (jacket, blazer, cardigan, vest, hoodie and "
        "its exact colour shade, e.g. navy, royal blue, moss green); bottom (shorts or trousers and colour); "
        "eye_color; watch_wrist (on which of the person's OWN wrists a watch is: left, right, none, not_visible).",
        'Answer ONLY with JSON: {"characters": [{"name": "...", "present": true, "hair_color": "...", '
        '"hair_length": "...", "top": "...", "outer_layer": "...", "bottom": "...", "eye_color": "...", '
        '"watch_wrist": "..."}]}',
    ])


def decide(rid: str, desc: dict) -> str:
    if not desc or desc.get("present") is False:
        return "not_visible"
    if str(desc.get("present")).lower() == "uncertain":
        return "uncertain"
    if rid == "CONAN_WATCH_LEFT":
        wrist = str(desc.get("watch_wrist", "")).lower()
        if any(u in wrist for u in UNSEEN):
            return "not_visible"
        if "uncertain" in wrist:
            return "uncertain"
        return "pass" if "left" in wrist else "fail"
    status = "pass"
    for attr, must, must_not in TWO_STAGE[rid]:
        value = " ".join(str(desc.get(a, "")) for a in attr.split("|")).lower()
        if not value.strip() or all(any(u in str(desc.get(a, "")).lower() for u in UNSEEN) for a in attr.split("|")):
            status = "not_visible" if status == "pass" else status
            continue
        if "uncertain" in value and status == "pass":
            status = "uncertain"
            continue
        ok = all(any(w in value for w in alt.split("|")) for alt in must) and not any(w in value for w in must_not)
        if not ok:
            status = "fail"
    return status


def agree(a: str, b: str) -> str:
    return a if a == b else "uncertain"


async def describe(provider, content) -> dict | None:
    for attempt in range(3):
        try:
            reply = await provider.chat_completion([{"role": "user", "content": content}], "muse-chat", timeout=600)
            return json.loads(re.search(r"\{.*\}", reply, re.S).group(0))
        except Exception as exc:  # noqa: BLE001
            print(f"  attempt {attempt + 1}: {exc}", flush=True)
            await asyncio.sleep(20)
    return None


def by_code(described: dict | None, cast: list[str]) -> dict[str, dict]:
    found = {}
    for item in (described or {}).get("characters", []):
        key = str(item.get("name", "")).lower()
        for c in cast:
            if WHO[c].split(":")[0].lower() in key:
                found[c] = item
    return found


async def main() -> None:
    done = json.loads(OUT.read_text()) if OUT.exists() else {}
    async with AsyncSessionLocal() as session:
        repo = StudioRepository(session)
        provider = _chat_provider(await repo.get_connection("conn_874fe6e7"))
        for shot_id in SHOTS:
            if shot_id in done:
                continue
            shot = await session.get(ShotRecord, shot_id)
            single = SINGLE[shot_id]["result"]["rules"]
            cast = [c for c in shot.subject_codes or [] if c in WHO
                    and any(r["rule_id"].split("_")[0] == WHO[c].split(":")[0].upper() for r in single)]
            [image] = await GenerationQueueService.load_reference_data_uris(session, shot, [shot.first_frame_asset_id])
            content = [{"type": "text", "text": prompt(cast)}, {"type": "image_url", "image_url": {"url": image}}]
            first, second = await asyncio.gather(describe(provider, content), describe(provider, content))
            desc_a, desc_b = by_code(first, cast), by_code(second, cast)
            rules = []
            for r in single:
                rid = r["rule_id"]
                if rid not in TWO_STAGE and rid != "CONAN_WATCH_LEFT":
                    rules.append({**r, "stage": "single"})
                    continue
                code = next(c for c in cast if WHO[c].split(":")[0].upper() == rid.split("_")[0])
                a, b = decide(rid, desc_a.get(code, {})), decide(rid, desc_b.get(code, {}))
                critical = RULES[rid]["severity"] == "critical"
                rules.append({"rule_id": rid, "status": agree(a, b) if critical else a, "call_a": a, "call_b": b,
                              "stage": "two, agreement" if critical else "two"})
            done[shot_id] = {"descriptions": {"a": first, "b": second}, "result": {"rules": rules}}
            OUT.write_text(json.dumps(done, ensure_ascii=False, indent=1))
            print(shot_id, [f"{x['rule_id']}={x['call_a']}/{x['call_b']}" for x in rules if "call_a" in x], flush=True)
        await session.rollback()


asyncio.run(main())
