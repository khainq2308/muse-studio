"""Repair image assets whose declared MIME type does not match their bytes.

Hand-made imports saved Flow first frames on 2026-10-31 as ``image/jpeg`` although the files were
WebP and PNG, and the first-frame guard (rightly) refuses to send such an asset to a video model.
Only the MIME column changes: the file, its name, size and SHA-256 are left as they are, and an
asset whose bytes are no known image type is reported, never touched.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from muse_orchestrator.models.domain import Asset
from muse_orchestrator.services.asset_storage import AssetStorageError, LocalAssetStorage

IMAGE_MIMES = ("image/png", "image/jpeg", "image/webp")


@dataclass(frozen=True)
class MimeRepair:
    asset_id: str
    project_id: str
    declared: str
    actual: str | None  # None: the file is missing, unreadable or not a known image type


async def find_mislabelled_images(session: AsyncSession, media_root: str | Path) -> list[MimeRepair]:
    """Every image asset whose bytes are not the type it declares."""
    storage = LocalAssetStorage(media_root)
    found: list[MimeRepair] = []
    rows = (await session.execute(select(Asset).where(Asset.mime_type.in_(IMAGE_MIMES)))).scalars()
    for asset in rows:
        try:
            with storage.resolve_safe_path(asset.storage_rel_path).open("rb") as stream:
                actual = LocalAssetStorage.sniff_image_mime(stream.read(16))
        except (AssetStorageError, OSError):
            actual = None
        if actual != asset.mime_type:
            found.append(MimeRepair(asset.id, asset.project_id, asset.mime_type, actual))
    return found


async def repair_mislabelled_images(session: AsyncSession, media_root: str | Path) -> list[MimeRepair]:
    """Correct the MIME of every asset whose bytes are another known image type, and commit.

    Returns everything found, fixed or not; a repair with ``actual`` None was left unchanged.
    """
    found = await find_mislabelled_images(session, media_root)
    for repair in found:
        if repair.actual is not None:
            asset = await session.get(Asset, repair.asset_id)
            if asset is not None:
                asset.mime_type = repair.actual
    await session.commit()
    return found
