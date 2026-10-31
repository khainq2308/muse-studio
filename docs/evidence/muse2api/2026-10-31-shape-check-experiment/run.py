"""Shape rules judged two ways on Conan v3 first frames (chat only).

Usage (from apps/orchestrator): python run.py DIR

- **A, current method:** the identity group of the frame check limited to the shape rules
  (CONAN_FACE, CONAN_HAIR_STYLE, CONAN_SCALE): a blind description of the frame alone, twice, then a
  text-only comparison with the approved values.
- **B, candidate:** the frame with Conan's face sheet and turnaround; the model compares SHAPES only
  (no colour, no expected text), feature by feature, twice.

Conan's proposed rules are treated as approved in this session only; the session is rolled back.
Writes DIR/predictions_a.json, DIR/predictions_b.json and DIR/calls.json. No result is shown in the
labelling page (label.html), so the labels are made blind.
"""
import asyncio
import copy
import dataclasses
import json
import re
import sys
from pathlib import Path

from muse_orchestrator.application.frame_qc_service import QC_JSON_ONLY_RETRY, FrameQcService
from muse_orchestrator.application.script_normalization_service import _chat_provider
from muse_orchestrator.core.database import AsyncSessionLocal
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ShotRecord
from muse_orchestrator.providers.base import ProviderFailure
from muse_orchestrator.services import rule_check
from muse_orchestrator.services.character_rules import Applied
from muse_orchestrator.services.continuity_state import scene_carried, scene_neighbours
from muse_orchestrator.services.frame_qc import qc_location
from muse_orchestrator.services.generation_queue import GenerationQueueService
from muse_orchestrator.services.screen_direction import for_cast
from muse_orchestrator.services.shot_context import check_selection, load_shot_context

PROJECT, CONNECTION, MODEL, CONAN = "proj_96993063f7", "conn_874fe6e7", "muse-chat", "char_conan_edogawa"
FACE_SHEET, TURNAROUND = "ast_2331cdedc7", "ast_8bd1baf7b7"
SHAPE_RULES = ("CONAN_FACE", "CONAN_HAIR_STYLE", "CONAN_SCALE")
OUT = Path(sys.argv[1])
CALLS: list[dict] = []
FEATURES = {
    "face_shape": "the outline of the face: cheeks, jaw, chin",
    "ears": "the size and shape of the ears",
    "nose": "the shape and size of the nose",
    "eye_shape": "the shape and size of the eyes (not their colour)",
    "hairstyle": "the hair silhouette: the fringe locks, the locks over the ears, the upright cowlick on top, the back",
    "proportions": "how many heads tall the body is (judge only when the whole body is visible)",
}
# Rule <- features: the rule fails when one of its visible features differs.
RULE_FEATURES = {"CONAN_FACE": ("face_shape", "ears", "nose", "eye_shape"), "CONAN_HAIR_STYLE": ("hairstyle",),
                 "CONAN_SCALE": ("proportions",)}


def shape_prompt() -> str:
    keys = ", ".join(f'"{k}": {{"frame": "...", "reference": "...", "verdict": "same|different|not_visible|uncertain"}}'
                     for k in FEATURES)
    return "\n".join([
        "Image 1 is a frame of an anime. Image 2 is the face reference sheet and image 3 the full-body turnaround "
        "of one character: Conan Edogawa, a boy who looks about 7 years old. Find him in image 1.",
        "Compare ONLY SHAPES between him in image 1 and the references, never colours (colours are checked "
        "elsewhere). A different camera angle, pose or facial expression is not a difference; judge the shape the "
        "references would have from that angle.",
        "For each feature write what image 1 shows, what the references show, then the verdict: same, different, "
        "not_visible (that part of him is not in image 1, or he is not in it) or uncertain (shown but too small, "
        "blurred or hidden to judge).",
        "Features: " + "; ".join(f"{k}: {v}" for k, v in FEATURES.items()) + ".",
        f"Answer ONLY with JSON: {{{keys}}}",
    ])


def parse_shape(reply: str) -> dict[str, dict]:
    match = re.search(r"\{.*\}", reply or "", re.S)
    data = json.loads(match.group(0)) if match else {}
    out = {}
    for key in FEATURES:
        item = data.get(key) if isinstance(data, dict) else None
        verdict = str((item or {}).get("verdict", "")).strip().lower() if isinstance(item, dict) else ""
        out[key] = {"verdict": verdict if verdict in ("same", "different", "not_visible", "uncertain") else "uncertain",
                    "frame": str((item or {}).get("frame", ""))[:300] if isinstance(item, dict) else ""}
    return out


def rule_status(features: dict[str, dict], rule_id: str) -> str:
    verdicts = [features[f]["verdict"] for f in RULE_FEATURES[rule_id]]
    if "different" in verdicts:
        return "fail"
    if all(v == "not_visible" for v in verdicts):
        return "not_visible"
    if "uncertain" in verdicts:
        return "uncertain"
    return "pass"


async def shape_call(provider, content) -> dict[str, dict]:
    """One method-B call; an answer without valid JSON is asked once more, as the product's check does."""
    messages = [{"role": "user", "content": content}]
    reply = await provider.chat_completion(messages, MODEL, timeout=600)
    try:
        return parse_shape(reply)
    except ValueError:
        messages += [{"role": "assistant", "content": reply}, {"role": "user", "content": QC_JSON_ONLY_RETRY}]
        return parse_shape(await provider.chat_completion(messages, MODEL, timeout=600))


class Recorder:
    def __init__(self, provider) -> None:
        self.provider = provider

    async def chat_completion(self, messages, model, *, timeout=None):
        for attempt in range(4):
            try:
                reply = await self.provider.chat_completion(messages, model, timeout=timeout)
                break
            except ProviderFailure as exc:  # a gateway 504 stopped the first run at frame 5
                if not exc.retryable or attempt == 3:
                    raise
                print(f"  retry after {exc.category.value}", flush=True)
                await asyncio.sleep(30)
        content = messages[-1]["content"]
        text = content if isinstance(content, str) else next(c["text"] for c in content if c["type"] == "text")
        images = 0 if isinstance(content, str) else sum(c["type"] == "image_url" for c in content)
        CALLS.append({"prompt": text, "images": images, "reply": reply})
        (OUT / "calls.json").write_text(json.dumps(CALLS, ensure_ascii=False, indent=1))
        return reply


async def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    if (OUT / "calls.json").exists():
        CALLS.extend(json.loads((OUT / "calls.json").read_text()))  # a resumed run keeps the earlier calls
    pred_a = json.loads((OUT / "predictions_a.json").read_text()) if (OUT / "predictions_a.json").exists() else {}
    pred_b = json.loads((OUT / "predictions_b.json").read_text()) if (OUT / "predictions_b.json").exists() else {}
    frames = json.loads((OUT / "frames.json").read_text())
    async with AsyncSessionLocal() as session:
        repo = StudioRepository(session)
        entries = {e.code_name: e for e in await repo.list_story_bible_entries(PROJECT)}
        dna = copy.deepcopy(entries[CONAN].mutable_attributes["dna"])
        for rule in dna["rules"]:
            rule["status"] = "approved"  # this session only
        for ref in dna["references"]:
            if ref["status"] == "needs_revalidation":
                ref["status"] = "approved"  # this session only
        entries[CONAN].mutable_attributes = {**entries[CONAN].mutable_attributes, "dna": dna}
        provider = Recorder(_chat_provider(await repo.get_connection(CONNECTION)))
        service = FrameQcService(repo, provider_factory=lambda _c: provider, sleep=asyncio.sleep)
        characters = [(c, e.display_name) for c, e in entries.items() if e.entry_type == "character"]
        for shot_id in frames:
            if shot_id in pred_a and shot_id in pred_b:
                continue
            shot = await session.get(ShotRecord, shot_id)
            [frame, face, turn] = await GenerationQueueService.load_reference_data_uris(
                session, shot, [shot.first_frame_asset_id, FACE_SHEET, TURNAROUND])
            if shot_id not in pred_a:
                _previous, master = await scene_neighbours(repo, shot)
                _continuity, direction = await scene_carried(repo, shot)
                context, profiles, _names = await load_shot_context(
                    repo, shot, entries, for_cast(direction, [(c, n) for c, n in characters if c in shot.subject_codes], characters))
                assert CONAN in profiles, "Conan is not ready with the in-memory approvals"
                selection = check_selection(context, shot, entries, master,
                                            set_checked=qc_location(shot, entries, master) is not None)
                people = [dataclasses.replace(p, rules=[r for r in p.rules if isinstance(r, Applied)
                                                        and r.rule.rule_id in SHAPE_RULES])
                          for p in service.identity_people(shot, context, entries, profiles, selection) if p.code == CONAN]
                plan = rule_check.plan(people, shot.composition or "", shot.action or "")
                plan = dataclasses.replace(plan, calls=2)  # two descriptions for every rule, as for B
                result = await service.identity(provider, plan, frame, MODEL, shot.first_frame_asset_id)
                pred_a[shot_id] = {r["rule_id"]: {"status": r["status"], "calls": r["calls"], "seen": r.get("seen", "")}
                                   for r in result["rules"]}
                (OUT / "predictions_a.json").write_text(json.dumps(pred_a, ensure_ascii=False, indent=1))
            if shot_id not in pred_b:
                content = [{"type": "text", "text": shape_prompt()},
                           *({"type": "image_url", "image_url": {"url": u}} for u in (frame, face, turn))]
                calls = [await shape_call(provider, content) for _ in range(2)]
                pred_b[shot_id] = {}
                for rule_id in SHAPE_RULES:
                    a, b = rule_status(calls[0], rule_id), rule_status(calls[1], rule_id)
                    # Same policy as the product: the critical scale rule needs both calls to agree.
                    status = (a if a == b else "uncertain") if rule_id == "CONAN_SCALE" else a
                    pred_b[shot_id][rule_id] = {"status": status, "calls": [a, b],
                                                "features": [{f: c[f] for f in RULE_FEATURES[rule_id]} for c in calls]}
                (OUT / "predictions_b.json").write_text(json.dumps(pred_b, ensure_ascii=False, indent=1))
            print(shot_id, {r: (pred_a[shot_id].get(r, {}).get("status"), pred_b[shot_id][r]["status"]) for r in SHAPE_RULES},
                  flush=True)
        await session.rollback()


asyncio.run(main())
