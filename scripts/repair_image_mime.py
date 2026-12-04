"""Find (and with --apply, fix) image assets whose MIME type does not match their bytes.

Uses the orchestrator's own settings (DATABASE_URL, MEDIA_ROOT), like the API. Dry run by default.

    cd apps/orchestrator && .venv/bin/python ../../scripts/repair_image_mime.py [--apply]
"""
from __future__ import annotations

import argparse
import asyncio
import sys

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from muse_orchestrator.core.config import settings
from muse_orchestrator.services.asset_repair import find_mislabelled_images, repair_mislabelled_images


async def main(apply: bool) -> int:
    engine = create_async_engine(settings.database_url)
    try:
        async with async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)() as session:
            run = repair_mislabelled_images if apply else find_mislabelled_images
            found = await run(session, settings.media_root)
    finally:
        await engine.dispose()
    for item in found:
        action = ("fixed" if apply else "would fix") if item.actual else "left unchanged (not a known image)"
        print(f"{item.asset_id} ({item.project_id}): declared {item.declared}, bytes {item.actual or '?'} - {action}")
    print(f"{len(found)} mislabelled image asset(s){'' if apply else ' (dry run; pass --apply to fix)'}")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true", help="write the corrected MIME types")
    sys.exit(asyncio.run(main(parser.parse_args().apply)))
