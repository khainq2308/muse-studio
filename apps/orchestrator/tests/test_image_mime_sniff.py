"""An image asset's MIME follows its bytes, so the first-frame guard never refuses a good frame."""
from __future__ import annotations

import io
from pathlib import Path

import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from muse_orchestrator.application.reference_image_service import _with_sniffed_image_mime
from muse_orchestrator.models.domain import Asset, Base, Project
from muse_orchestrator.providers.base import StoredMedia
from muse_orchestrator.services.asset_repair import find_mislabelled_images, repair_mislabelled_images
from muse_orchestrator.services.asset_storage import LocalAssetStorage


def _image(fmt: str) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), "red").save(buffer, format=fmt)
    return buffer.getvalue()


def test_the_type_is_read_from_the_bytes() -> None:
    assert LocalAssetStorage.sniff_image_mime(_image("PNG")) == "image/png"
    assert LocalAssetStorage.sniff_image_mime(_image("JPEG")) == "image/jpeg"
    assert LocalAssetStorage.sniff_image_mime(_image("WEBP")) == "image/webp"
    assert LocalAssetStorage.sniff_image_mime(b"RIFF\x00\x00\x00\x00WAVEfmt ") is None
    assert LocalAssetStorage.sniff_image_mime(b"") is None


def test_a_generated_image_is_stored_as_what_it_really_is(tmp_path: Path) -> None:
    path = tmp_path / "first_frame.jpg"
    path.write_bytes(_image("WEBP"))
    stored = _with_sniffed_image_mime(StoredMedia(str(path), "image/jpeg", 1, "0" * 64))
    assert stored.mime_type == "image/webp"
    LocalAssetStorage.verify_mime_signature(path.read_bytes(), stored.mime_type)
    # A truthful declaration, or bytes that are no known image, are left as they are.
    assert _with_sniffed_image_mime(StoredMedia(str(path), "image/webp", 1, "0" * 64)).mime_type == "image/webp"
    other = tmp_path / "x.bin"
    other.write_bytes(b"not an image at all")
    assert _with_sniffed_image_mime(StoredMedia(str(other), "image/png", 1, "0" * 64)).mime_type == "image/png"


@pytest.fixture()
async def maker(tmp_path: Path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'repair.sqlite3'}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    await engine.dispose()


async def test_the_repair_fixes_mislabelled_frames_and_leaves_unknown_files_alone(maker, tmp_path: Path) -> None:
    root = tmp_path / "media"
    (root / "p").mkdir(parents=True)
    files = {"ast_webp": _image("WEBP"), "ast_png": _image("PNG"), "ast_ok": _image("JPEG"), "ast_junk": b"junk" * 8}
    for asset_id, data in files.items():
        (root / "p" / f"{asset_id}.jpg").write_bytes(data)
    async with maker() as session:
        session.add(Project(id="p", name="p"))
        await session.flush()
        for asset_id, data in files.items():
            session.add(Asset(id=asset_id, project_id="p", asset_type="reference", filename=f"{asset_id}.jpg",
                              storage_rel_path=f"p/{asset_id}.jpg", mime_type="image/jpeg",
                              size_bytes=len(data), sha256="0" * 64))
        await session.commit()

    async with maker() as session:
        found = {item.asset_id: item.actual for item in await find_mislabelled_images(session, root)}
        assert found == {"ast_webp": "image/webp", "ast_png": "image/png", "ast_junk": None}
        # The dry run changed nothing.
        assert (await session.get(Asset, "ast_webp")).mime_type == "image/jpeg"

    async with maker() as session:
        await repair_mislabelled_images(session, root)
    async with maker() as session:
        mimes = {asset_id: (await session.get(Asset, asset_id)).mime_type for asset_id in files}
    assert mimes == {"ast_webp": "image/webp", "ast_png": "image/png", "ast_ok": "image/jpeg", "ast_junk": "image/jpeg"}
