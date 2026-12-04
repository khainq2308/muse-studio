"""muse.ai view-following experiment (docs/CHARACTER_DNA_SPEC.md 14.6, operator decision 2026-10-30).

Seven views of Conan alone, four images each, under the same conditions: shot sht_d007b39a
(close-up, eye level, living room) with a neutral opening state, no screen direction and no previous
shot. The first-frame prompt and the references are built as the pipeline builds them; only the view
sentence (services/shot_state.view_sentence) changes. Runs on a copy of the dev database with its
own media root (DATABASE_URL, MEDIA_ROOT): the project itself is never written.

Usage (from apps/orchestrator): DATABASE_URL=... MEDIA_ROOT=... python run.py OUT_DIR REAL_MEDIA_ROOT
"""
import asyncio
import json
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

from sqlalchemy import select

from muse_orchestrator.application.reference_image_service import TARGET_SHOT_FIRST_FRAME, ReferenceImageService
from muse_orchestrator.core.config import settings
from muse_orchestrator.core.database import AsyncSessionLocal
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import Asset, ReferenceImageJob, ShotRecord
from muse_orchestrator.services.continuity_state import scene_neighbours
from muse_orchestrator.services.reference_prompts import (
    master_frame_note,
    shot_first_frame_prompt,
    shot_reference_asset_ids,
    with_style_reference,
)
from muse_orchestrator.services.shot_state import CameraView, face_view, view_sentence

OUT = Path(sys.argv[1])
REAL_MEDIA = Path(sys.argv[2])
PROJECT, SHOT, CONNECTION, MODEL = "proj_96993063f7", "sht_d007b39a", "conn_874fe6e7", "muse-image"
CONAN = "char_conan_edogawa"
IMAGES_PER_CASE = 4
DRY = "--dry" in sys.argv
L, R = "character_left", "character_right"
# Case -> (camera_view, head_turn). Expected face view and side follow from spec 8.4 (D46).
CASES = {
    "front": (CameraView(angle="front"), "forward"),
    "front_turn_left": (CameraView(angle="front"), "toward_character_left"),
    "front_turn_right": (CameraView(angle="front"), "toward_character_right"),
    "three_quarter_left": (CameraView(angle="three_quarter", visible_side=L), "forward"),
    "three_quarter_right": (CameraView(angle="three_quarter", visible_side=R), "forward"),
    "profile_left": (CameraView(angle="profile", visible_side=L), "forward"),
    "profile_right": (CameraView(angle="profile", visible_side=R), "forward"),
}
NEUTRAL = "Conan stands still in the living room, calm, arms relaxed at his sides"


def gateway_revision() -> str:
    try:
        root = Path(__file__).resolve()
        repo = Path("/Users/khainq/NAL/Vibe Coding/muse2api")
        return subprocess.run(["git", "-C", str(repo), "rev-parse", "--short", "HEAD"], capture_output=True,
                              text=True, timeout=10).stdout.strip() or f"unknown ({root.name})"
    except Exception:  # noqa: BLE001
        return "unknown"


async def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    results_path = OUT / "results.json"
    results = json.loads(results_path.read_text()) if results_path.exists() else {
        "model_id": MODEL, "connection_id": CONNECTION, "shot_id": SHOT, "gateway_revision": gateway_revision(),
        "started_at": datetime.now(timezone.utc).isoformat(), "images_per_case": IMAGES_PER_CASE, "cases": {},
    }
    async with AsyncSessionLocal() as session:
        repo = StudioRepository(session)
        service = ReferenceImageService(repo)
        project = await service._project(PROJECT)
        connection = await service._connection(CONNECTION)
        entries, style = await service._bible(PROJECT)
        shot = await session.get(ShotRecord, SHOT)
        _previous_end, master = await scene_neighbours(repo, shot)
        neutral = SimpleNamespace(**{c.key: getattr(shot, c.key) for c in ShotRecord.__table__.columns})
        neutral.first_frame_prompt = ""
        neutral.action_start = neutral.action = NEUTRAL
        neutral.composition = "Conan alone in the frame, head and shoulders, the living room behind him"
        neutral.screen_direction = neutral.continuity_state = neutral.emotion = ""
        neutral.prop_codes = []
        refs_base = shot_reference_asset_ids(neutral, entries, master)
        for asset_id in [*refs_base, *(style.reference_asset_ids[:1] if style else [])]:
            asset = await session.get(Asset, asset_id)
            target = Path(settings.media_root) / asset.storage_rel_path
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(REAL_MEDIA / asset.storage_rel_path, target)
        for case, (view, turn) in CASES.items():
            fv = face_view(view, turn)
            sentence = view_sentence(view, turn)
            text = shot_first_frame_prompt(neutral, entries, style, views={CONAN: sentence})
            text, refs = with_style_reference(text, refs_base, style)
            note = master_frame_note(refs, master)
            if note:
                text = f"{text}\n{note}"
            entry = results["cases"].setdefault(case, {
                "camera_view": view.model_dump(), "head_turn": turn, "expected_face_view": fv.view,
                "expected_side": fv.side, "view_sentence": sentence, "prompt": text, "references": refs, "images": [],
            })
            if DRY:
                print(f"== {case}: {fv.view} {fv.side} | {sentence}\n{text}\nrefs={refs}\n")
                continue
            recorded = {i["job_id"] for e in results["cases"].values() for i in e["images"]}
            # Jobs that finished before a crash of this script are adopted, never rendered again.
            # Only jobs of this run (created after it started): an earlier round may have sent the
            # same prompt under other conditions (round 2 had no reference images).
            started = datetime.fromisoformat(results["started_at"])
            leftovers = [j for j in (await session.execute(select(ReferenceImageJob).where(
                ReferenceImageJob.target_id == SHOT, ReferenceImageJob.prompt == text,
                ReferenceImageJob.state == "succeeded"))).scalars()
                if j.id not in recorded and j.created_at.replace(tzinfo=timezone.utc) >= started]
            while len([i for i in entry["images"] if i.get("file")]) < IMAGES_PER_CASE:
                if leftovers:
                    job = leftovers.pop(0)
                    state = job.state
                else:
                    job = await service._stage(project, connection, MODEL, TARGET_SHOT_FIRST_FRAME, SHOT, text, refs)
                    state = await service.run_job(job.id)
                    job = await session.get(ReferenceImageJob, job.id)
                record = {"job_id": job.id, "state": state, "error": job.error_message_redacted,
                          "finished_at": datetime.now(timezone.utc).isoformat()}
                if state == "succeeded" and job.result_asset_id:
                    asset = await session.get(Asset, job.result_asset_id)
                    n = len([i for i in entry["images"] if i.get("file")]) + 1
                    name = f"{case}_{n}{Path(asset.storage_rel_path).suffix}"
                    shutil.copy2(Path(settings.media_root) / asset.storage_rel_path, OUT / name)
                    record["file"] = name
                entry["images"].append(record)
                results_path.write_text(json.dumps(results, ensure_ascii=False, indent=1))
                print(case, record.get("file") or f"{state}: {record['error']}", flush=True)
                if len([i for i in entry["images"] if not i.get("file")]) >= 3:
                    print(case, "stopping: three failures", flush=True)
                    break
    if DRY:
        return
    results["finished_at"] = datetime.now(timezone.utc).isoformat()
    results_path.write_text(json.dumps(results, ensure_ascii=False, indent=1))


asyncio.run(main())
