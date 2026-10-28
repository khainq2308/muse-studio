"""Backup restore keeps audio assets (ADR-009 rules: re-extracted, re-hashed, magic bytes +
FFprobe like an upload) and remaps the timeline's audio-track references."""

from __future__ import annotations

import hashlib
import io
import os
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

_TEMP_MEDIA_DIR = tempfile.mkdtemp(prefix="muse_restore_audio_test_")
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", _TEMP_MEDIA_DIR)

from muse_orchestrator.core.config import settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Asset, Base  # noqa: E402

_HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
_SESSION_MAKER: async_sessionmaker[AsyncSession] | None = None


@pytest.fixture
def real_ffmpeg() -> None:
    if _HAVE_FFMPEG:
        return
    if os.environ.get("REQUIRE_FFMPEG") == "1":
        pytest.fail("REQUIRE_FFMPEG=1 but ffmpeg/ffprobe are not installed; CI must install them.")
    pytest.skip("ffmpeg and ffprobe are not installed")


needs_ffmpeg = pytest.mark.usefixtures("real_ffmpeg")


@pytest.fixture()
async def client(monkeypatch: pytest.MonkeyPatch):
    global _SESSION_MAKER
    monkeypatch.setattr(settings, "media_root", _TEMP_MEDIA_DIR)
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    _SESSION_MAKER = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)

    async def override_get_db():
        async with _SESSION_MAKER() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        yield ac
    app.dependency_overrides.clear()
    await engine.dispose()


def _sine(path: Path, seconds: float = 1.5, *extra: str) -> bytes:
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
         "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", *extra, str(path)],
        check=True, timeout=60,
    )
    return path.read_bytes()


async def _project_with_music(client: AsyncClient, content: bytes, filename: str, mime: str) -> tuple[str, dict]:
    created = await client.post("/api/v1/projects", json={"name": "Restore audio source"})
    assert created.status_code == 201, created.text
    project_id = created.json()["id"]
    uploaded = await client.post(
        "/api/v1/assets/upload",
        data={"project_id": project_id, "asset_type": "audio"},
        files={"file": (filename, content, mime)},
    )
    assert uploaded.status_code in (200, 201), uploaded.text
    audio = uploaded.json()
    assembled = await client.post(
        f"/api/v1/projects/{project_id}/timeline/assemble",
        json={
            "custom_clips": [],
            "audio_tracks": [{
                "track_type": "music", "name": "Theme", "asset_id": audio["id"],
                "volume": 0.6, "fade_in_seconds": 0.5, "fade_out_seconds": 1.0, "muted": False,
            }],
        },
    )
    assert assembled.status_code == 201, assembled.text
    return project_id, audio


async def _backup_zip(client: AsyncClient, project_id: str) -> bytes:
    created = await client.post(f"/api/v1/projects/{project_id}/backup")
    assert created.status_code == 201, created.text
    downloaded = await client.get(f"/api/v1/backups/{created.json()['id']}/download")
    assert downloaded.status_code == 200
    return downloaded.content


async def _restore(client: AsyncClient, archive: bytes):
    return await client.post(
        "/api/v1/backups/restore", files={"file": ("backup.zip", archive, "application/zip")}
    )


def _rewrite_media(archive: bytes, replace) -> bytes:
    """Copy the archive, passing every media/ entry through ``replace(name, data)``."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(archive)) as source, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for info in source.infolist():
            data = source.read(info)
            if info.filename.startswith("media/"):
                data = replace(info.filename, data)
            target.writestr(info.filename, data)
    return out.getvalue()


@needs_ffmpeg
@pytest.mark.parametrize(
    ("filename", "mime", "extra"),
    [
        ("theme.wav", "audio/wav", ()),
        ("theme.mp3", "audio/mpeg", ()),
        ("theme.m4a", "audio/mp4", ("-c:a", "aac")),
    ],
)
async def test_restore_keeps_audio_asset_and_remaps_the_music_track(
    client: AsyncClient, tmp_path: Path, filename: str, mime: str, extra: tuple[str, ...]
) -> None:
    content = _sine(tmp_path / filename, 1.5, *extra)
    project_id, audio = await _project_with_music(client, content, filename, mime)

    restored = await _restore(client, await _backup_zip(client, project_id))

    assert restored.status_code == 201, restored.text
    body = restored.json()
    new_project_id = body["project_id"]
    assert body["report"]["tables_restored"]["assets"] == 1
    assert body["report"]["media_restored"] == 1
    assert body["report"]["media_missing"] == []

    assert _SESSION_MAKER is not None
    async with _SESSION_MAKER() as db:
        assets = (await db.execute(select(Asset).where(Asset.project_id == new_project_id))).scalars().all()
    assert len(assets) == 1
    restored_audio = assets[0]
    assert restored_audio.id != audio["id"]
    assert restored_audio.asset_type == "audio"
    assert restored_audio.mime_type == mime
    stored = Path(_TEMP_MEDIA_DIR, restored_audio.storage_rel_path)
    assert stored.is_file()
    assert restored_audio.sha256 == hashlib.sha256(stored.read_bytes()).hexdigest()  # re-hashed
    assert stored.read_bytes() == content

    timeline = await client.get(f"/api/v1/projects/{new_project_id}/timeline")
    assert timeline.status_code == 200, timeline.text
    tracks = timeline.json()["manifest"]["audio_tracks"]
    assert [track["asset_id"] for track in tracks] == [restored_audio.id]
    assert tracks[0]["volume"] == 0.6 and tracks[0]["muted"] is False

    listed = await client.get(f"/api/v1/projects/{new_project_id}/assets", params={"asset_type": "audio"})
    assert listed.status_code == 200
    assert [item["id"] for item in listed.json()] == [restored_audio.id]


@needs_ffmpeg
async def test_restore_drops_audio_whose_bytes_do_not_match_the_declared_type(
    client: AsyncClient, tmp_path: Path
) -> None:
    content = _sine(tmp_path / "theme.wav")
    project_id, _audio = await _project_with_music(client, content, "theme.wav", "audio/wav")
    archive = await _backup_zip(client, project_id)
    # An attacker swaps the WAV bytes for a PNG while the row still says audio/wav.
    tampered = _rewrite_media(archive, lambda _name, _data: b"\x89PNG\r\n\x1a\n" + b"\x00" * 128)

    restored = await _restore(client, tampered)

    assert restored.status_code == 201, restored.text
    report = restored.json()["report"]
    assert report["media_restored"] == 0
    assert report["media_missing"] == ["theme.wav"]
    timeline = await client.get(f"/api/v1/projects/{restored.json()['project_id']}/timeline")
    assert timeline.json()["manifest"]["audio_tracks"][0]["asset_id"] is None


@needs_ffmpeg
async def test_restore_drops_audio_with_a_valid_header_but_no_decodable_stream(
    client: AsyncClient, tmp_path: Path
) -> None:
    content = _sine(tmp_path / "theme.wav")
    project_id, _audio = await _project_with_music(client, content, "theme.wav", "audio/wav")
    archive = await _backup_zip(client, project_id)
    # Magic bytes still say RIFF/WAVE, but the rest is garbage FFprobe cannot read as audio.
    tampered = _rewrite_media(archive, lambda _name, data: data[:12] + b"\x00" * 64)

    restored = await _restore(client, tampered)

    assert restored.status_code == 201, restored.text
    assert restored.json()["report"]["media_restored"] == 0


def test_restore_allowlist_covers_every_uploadable_audio_type() -> None:
    from muse_orchestrator.services.asset_storage import AUDIO_MIME_TYPES
    from muse_orchestrator.services.backup_service import RESTORE_ALLOWED_MIME_TYPES

    assert AUDIO_MIME_TYPES <= RESTORE_ALLOWED_MIME_TYPES
