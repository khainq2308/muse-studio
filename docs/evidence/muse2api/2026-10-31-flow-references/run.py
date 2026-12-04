"""Redraw the reference images of the Conan v4 project with Google Flow (``flow-image``), none of the
earlier muse.ai images used as a reference.

Usage (from apps/orchestrator): python run.py DIR
1. records and removes the entries' current reference images (locations and the characters other
   than Conan; Conan's typed references stay until new ones are approved). The style image is the
   operator's own upload (conan-style-reference.png), not a muse.ai image, and stays;
2. draws each location, then each character, with the style image first;
3. draws three canonical candidates for Conan (face sheet and turnaround follow the operator's pick);
4. writes DIR/results.json and DIR/contact_sheet.jpg.
"""
import asyncio
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw
from sqlalchemy import select

from muse_orchestrator.application.reference_image_service import ReferenceImageService
from muse_orchestrator.core.config import settings
from muse_orchestrator.core.database import AsyncSessionLocal
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import Asset, ReferenceImageJob, StoryBibleEntry

PROJECT, CONNECTION, MODEL, CONAN = "proj_313fc028c7", "conn_874fe6e7", "flow-image", "char_conan_edogawa"
OUT = Path(sys.argv[1])


def save(results: dict) -> None:
    (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))


async def run(job_id: str, label: str, results: dict) -> None:
    async with AsyncSessionLocal() as session:
        state = await ReferenceImageService(StudioRepository(session)).run_job(job_id)
        job = await session.get(ReferenceImageJob, job_id)
        results["jobs"].append({"target": label, "job_id": job_id, "state": state, "prompt": job.prompt,
                                "references": job.reference_asset_ids, "asset": job.result_asset_id,
                                "error": job.error_message_redacted or ""})
        save(results)
        print("image", label, state, job.error_message_redacted or "", flush=True)


async def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    results = {"model": MODEL, "removed": {}, "jobs": []}
    async with AsyncSessionLocal() as session:
        rows = (await session.execute(select(StoryBibleEntry).where(StoryBibleEntry.project_id == PROJECT))).scalars()
        targets = [e for e in rows if e.reference_asset_ids and e.code_name != CONAN and e.entry_type != "style"]
        for entry in targets:
            results["removed"][entry.code_name] = list(entry.reference_asset_ids)
            entry.reference_asset_ids = []
        await session.commit()
        order = sorted(targets, key=lambda e: (e.entry_type != "location", e.code_name))
        codes = [e.code_name for e in order]
    save(results)
    for code in codes:
        async with AsyncSessionLocal() as session:
            job = await ReferenceImageService(StudioRepository(session)).create_bible_job(
                PROJECT, code, connection_id=CONNECTION, model_id=MODEL, prompt=None, reference_asset_ids=[])
            job_id = job.id
        await run(job_id, code, results)
    async with AsyncSessionLocal() as session:
        jobs = await ReferenceImageService(StudioRepository(session)).create_sheet_jobs(
            PROJECT, CONAN, kind="canonical", connection_id=CONNECTION, model_id=MODEL,
            outfit_id=None, prop_id=None, panels=None, count=3)
        ids = [j.id for j in jobs]
    for n, job_id in enumerate(ids, 1):
        await run(job_id, f"{CONAN} canonical {n}", results)
    async with AsyncSessionLocal() as session:
        tiles = []
        for item in results["jobs"]:
            asset = await session.get(Asset, item["asset"]) if item["asset"] else None
            if asset is not None:
                tiles.append((item["target"], Path(settings.media_root) / asset.storage_rel_path))
    width, height = 640, 360
    sheet = Image.new("RGB", (width * 2, height * ((len(tiles) + 1) // 2)), "white")
    draw = ImageDraw.Draw(sheet)
    for n, (label, path) in enumerate(tiles):
        x, y = (n % 2) * width, (n // 2) * height
        with Image.open(path) as image:
            image = image.convert("RGB")
            image.thumbnail((width, height))
            sheet.paste(image, (x + (width - image.width) // 2, y + (height - image.height) // 2))
        draw.text((x + 8, y + 8), label, fill="red")
    sheet.save(OUT / "contact_sheet.jpg", quality=80)


asyncio.run(main())
