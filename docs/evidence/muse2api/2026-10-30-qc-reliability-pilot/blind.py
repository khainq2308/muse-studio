"""Blind-description probe: Conan's colours and watch wrist, asked without the expected values.

Tests whether the rule prompt's expected value ("navy blazer", "black hair") leads the model to
confirm it. Read-only; writes blind.json.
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
SHOTS = [s for s in json.loads((HERE / "shots.json").read_text())]
OUT = HERE / "blind.json"
PROMPT = (
    "Look at this anime frame. Find the small boy who wears glasses (a 7-year-old child). Describe only what "
    "you can see, in plain colour words, without guessing:\n"
    "- hair_color: the colour of his hair (for example black, dark brown, brown);\n"
    "- blazer_color: the colour of his jacket (for example navy, royal blue, light blue);\n"
    "- shorts_color: the colour of his shorts or trousers, or not_visible;\n"
    "- watch_wrist: on which of HIS OWN wrists a watch is, left or right, or none, or not_visible.\n"
    'Answer ONLY with JSON: {"boy_present": true|false, "hair_color": "...", "blazer_color": "...", '
    '"shorts_color": "...", "watch_wrist": "left|right|none|not_visible", "notes": "..."}'
)


async def main() -> None:
    done = json.loads(OUT.read_text()) if OUT.exists() else {}
    async with AsyncSessionLocal() as session:
        repo = StudioRepository(session)
        provider = _chat_provider(await repo.get_connection("conn_874fe6e7"))
        for shot_id in SHOTS:
            shot = await session.get(ShotRecord, shot_id)
            if shot_id in done or "char_conan_edogawa" not in (shot.subject_codes or []):
                continue
            [image] = await GenerationQueueService.load_reference_data_uris(session, shot, [shot.first_frame_asset_id])
            content = [{"type": "text", "text": PROMPT}, {"type": "image_url", "image_url": {"url": image}}]
            for attempt in range(3):
                try:
                    reply = await provider.chat_completion([{"role": "user", "content": content}], "muse-chat", timeout=600)
                    done[shot_id] = json.loads(re.search(r"\{.*\}", reply, re.S).group(0))
                    break
                except Exception as exc:  # noqa: BLE001
                    print(f"{shot_id} attempt {attempt + 1}: {exc}", flush=True)
                    await asyncio.sleep(20)
            OUT.write_text(json.dumps(done, ensure_ascii=False, indent=1))
            print(shot_id, done.get(shot_id), flush=True)
        await session.rollback()


asyncio.run(main())
