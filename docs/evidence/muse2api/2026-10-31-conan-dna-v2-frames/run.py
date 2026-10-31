"""Regenerate Conan v3's first frames with the approved DNA v2 and check them (image quota: one image
per Conan shot that is not chained).

Usage (from apps/orchestrator): python run.py DIR
1. stages a first-frame job per shot casting Conan (the product's batch, chained shots skipped) and
   runs them one after another (no worker locally), recording each job's prompt and selection;
2. runs the first-frame check, version 3 (identity group included), on the new frames;
3. writes DIR/results.json and DIR/contact_sheet.jpg (old frame left, new frame right).
"""
import asyncio
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

from muse_orchestrator.application.frame_qc_service import FrameQcService
from muse_orchestrator.application.reference_image_service import ReferenceImageService
from muse_orchestrator.core.config import settings
from muse_orchestrator.core.database import AsyncSessionLocal
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import Asset, ReferenceImageJob, ShotRecord

PROJECT, CONNECTION, MODEL, CONAN = "proj_96993063f7", "conn_874fe6e7", "muse-image", "char_conan_edogawa"
OUT = Path(sys.argv[1])


def save(results: dict) -> None:
    (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))


async def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    results = json.loads((OUT / "results.json").read_text()) if (OUT / "results.json").exists() else {"shots": {}}
    async with AsyncSessionLocal() as session:
        shots = [s for s in await StudioRepository(session).list_project_shots(PROJECT) if CONAN in (s.subject_codes or [])]
        ids = [s.id for s in shots if s.id not in results["shots"] or not results["shots"][s.id].get("new_asset")]
        for s in shots:
            results["shots"].setdefault(s.id, {"old_asset": s.first_frame_asset_id})
        save(results)
    if ids:
        async with AsyncSessionLocal() as session:
            service = ReferenceImageService(StudioRepository(session))
            jobs, skipped = await service.create_first_frame_batch(PROJECT, connection_id=CONNECTION, model_id=MODEL,
                                                                   shot_ids=ids, only_missing=False)
            staged = [(j.id, j.target_id) for j in jobs]
            results["skipped"] = skipped
            for job in jobs:
                results["shots"][job.target_id].update(job_id=job.id, prompt=job.prompt,
                                                       selection=job.reference_selection)
            save(results)
        for job_id, shot_id in staged:
            async with AsyncSessionLocal() as session:
                state = await ReferenceImageService(StudioRepository(session)).run_job(job_id)
                job = await session.get(ReferenceImageJob, job_id)
                results["shots"][shot_id].update(job_state=state, error=job.error_message_redacted or "",
                                                 new_asset=job.result_asset_id)
                save(results)
                print("frame", shot_id, state, job.error_message_redacted or "", flush=True)
    checked = [sid for sid, r in results["shots"].items() if r.get("new_asset") and "qc" not in r]
    if checked:
        async with AsyncSessionLocal() as session:
            service = FrameQcService(StudioRepository(session))
            queued, _skipped = await service.stage(PROJECT, connection_id=CONNECTION, model_id=None,
                                                   shot_ids=checked, only_unchecked=False)
            await service.run_batch(PROJECT, queued)
        async with AsyncSessionLocal() as session:
            for shot_id in checked:
                shot = await session.get(ShotRecord, shot_id)
                results["shots"][shot_id]["qc"] = shot.first_frame_qc
                save(results)
                qc = shot.first_frame_qc or {}
                fails = [f"{r['rule_id']}={r['status']}" for r in (qc.get("identity") or {}).get("rules", [])
                         if r.get("character") == CONAN and r["status"] in ("fail", "uncertain")]
                print("qc", shot_id, qc.get("state"), qc.get("verdict"), fails, flush=True)
    async with AsyncSessionLocal() as session:
        rows = []
        for shot_id, r in results["shots"].items():
            if not r.get("new_asset"):
                continue
            paths = []
            for asset_id in (r["old_asset"], r["new_asset"]):
                asset = await session.get(Asset, asset_id) if asset_id else None
                paths.append(Path(settings.media_root) / asset.storage_rel_path if asset else None)
            rows.append((shot_id, *paths))
    width, height = 640, 360
    sheet = Image.new("RGB", (width * 2, height * len(rows)), "white")
    draw = ImageDraw.Draw(sheet)
    for n, (shot_id, old, new) in enumerate(rows):
        for col, path in enumerate((old, new)):
            if path is not None and path.exists():
                with Image.open(path) as image:
                    sheet.paste(image.convert("RGB").resize((width, height)), (col * width, n * height))
        draw.text((8, n * height + 8), f"{shot_id} old", fill="yellow")
        draw.text((width + 8, n * height + 8), f"{shot_id} new (DNA v2)", fill="yellow")
    sheet.save(OUT / "contact_sheet.jpg", quality=80)


asyncio.run(main())
