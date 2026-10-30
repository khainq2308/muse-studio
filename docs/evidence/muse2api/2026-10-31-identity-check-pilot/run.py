"""Live run of the step-1D identity group: first frames and one take of Conan v3 (chat only).

Usage (from apps/orchestrator): python run.py OUTPUT_DIR
Conan's proposed rules are treated as approved in this session only; the session is rolled back, so
nothing is written to the database. Every chat request and reply is recorded in OUTPUT_DIR/calls.json.
"""
import asyncio
import copy
import json
import sys
from pathlib import Path

from sqlalchemy import select

from muse_orchestrator.application.clip_check_service import ClipCheckService
from muse_orchestrator.application.frame_qc_service import FrameQcService
from muse_orchestrator.application.script_normalization_service import _chat_provider
from muse_orchestrator.core.database import AsyncSessionLocal
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ShotRecord, ShotTakeRecord
from muse_orchestrator.services import rule_check
from muse_orchestrator.services.continuity_state import scene_carried, scene_neighbours
from muse_orchestrator.services.frame_qc import qc_location
from muse_orchestrator.services.generation_queue import GenerationQueueService
from muse_orchestrator.services.screen_direction import for_cast
from muse_orchestrator.services.shot_context import check_selection, load_shot_context

PROJECT, CONNECTION, MODEL, CONAN = "proj_96993063f7", "conn_874fe6e7", "muse-chat", "char_conan_edogawa"
FIRST_FRAMES = ["sht_58cad7c1", "sht_ca5db93a", "sht_0ec485e6"]
CLIP_SHOT = "sht_e92a5d07"
OUT = Path(sys.argv[1])
CALLS: list[dict] = []


class Recorder:
    """The chat provider, recording each request's text and the reply."""

    def __init__(self, provider) -> None:
        self.provider = provider

    async def chat_completion(self, messages, model, *, timeout=None):
        reply = await self.provider.chat_completion(messages, model, timeout=timeout)
        content = messages[-1]["content"]
        text = content if isinstance(content, str) else next(c["text"] for c in content if c["type"] == "text")
        CALLS.append({"prompt": text, "images": 0 if isinstance(content, str) else sum(c["type"] == "image_url" for c in content),
                      "reply": reply})
        (OUT / "calls.json").write_text(json.dumps(CALLS, ensure_ascii=False, indent=1))
        return reply


async def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    results: dict = {"first_frames": {}, "clip": None}
    async with AsyncSessionLocal() as session:
        repo = StudioRepository(session)
        entries = {e.code_name: e for e in await repo.list_story_bible_entries(PROJECT)}
        dna = copy.deepcopy(entries[CONAN].mutable_attributes["dna"])
        for rule in dna["rules"]:
            rule["status"] = "approved"  # this session only
        entries[CONAN].mutable_attributes = {**entries[CONAN].mutable_attributes, "dna": dna}
        provider = Recorder(_chat_provider(await repo.get_connection(CONNECTION)))
        frames = FrameQcService(repo, provider_factory=lambda _c: provider)
        characters = [(c, e.display_name) for c, e in entries.items() if e.entry_type == "character"]
        for shot_id in FIRST_FRAMES:
            shot = await session.get(ShotRecord, shot_id)
            _previous, master = await scene_neighbours(repo, shot)
            _continuity, direction = await scene_carried(repo, shot)
            context, profiles, _names = await load_shot_context(
                repo, shot, entries, for_cast(direction, [(c, n) for c, n in characters if c in shot.subject_codes], characters))
            assert CONAN in profiles, "Conan is not ready with the rules approved in memory"
            location = qc_location(shot, entries, master)
            selection = check_selection(context, shot, entries, master, set_checked=location is not None)
            plan = rule_check.plan(frames.identity_people(shot, context, entries, profiles, selection),
                                   shot.composition or "", shot.action or "")
            [frame] = await GenerationQueueService.load_reference_data_uris(session, shot, [shot.first_frame_asset_id])
            results["first_frames"][shot_id] = await frames.identity(provider, plan, frame, MODEL, shot.first_frame_asset_id)
            (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))
            print(shot_id, [(r["rule_id"], r["status"], r.get("calls")) for r in results["first_frames"][shot_id]["rules"]
                            if r["character"] == CONAN], flush=True)
        take = (await session.execute(select(ShotTakeRecord).where(ShotTakeRecord.shot_id == CLIP_SHOT)
                                      .order_by(ShotTakeRecord.is_selected.desc(), ShotTakeRecord.take_number))).scalars().first()
        clip = ClipCheckService(repo, provider_factory=lambda _c: provider)
        results["clip"] = await clip.check_take(PROJECT, take.id, connection_id=CONNECTION, model_id=MODEL)
        (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))
        print("clip", take.id, results["clip"]["coverage"], results["clip"]["drift"], flush=True)
        await session.rollback()


asyncio.run(main())
