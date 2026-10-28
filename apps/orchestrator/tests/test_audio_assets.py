"""Audio uploads (magic bytes + bounded FFprobe) and the project asset listing route."""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_audio_assets_test_"))

from muse_orchestrator.core.config import settings
from muse_orchestrator.core.database import get_db
from muse_orchestrator.main import app
from muse_orchestrator.models.domain import Base
from muse_orchestrator.services.asset_storage import AssetStorageError, LocalAssetStorage

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"audio-listing-test"
_HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


@pytest.fixture
def real_ffmpeg() -> None:
    """Skip without FFmpeg on a dev machine, but fail (never skip) when CI requires it."""
    if _HAVE_FFMPEG:
        return
    if os.environ.get("REQUIRE_FFMPEG") == "1":
        pytest.fail("REQUIRE_FFMPEG=1 but ffmpeg/ffprobe are not installed; CI must install them.")
    pytest.skip("ffmpeg and ffprobe are not installed")


needs_ffmpeg = pytest.mark.usefixtures("real_ffmpeg")


@pytest.fixture()
async def client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        yield ac
    app.dependency_overrides.clear()
    await engine.dispose()


def _ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", *args], check=True, timeout=60)


def make_sine(path: Path, seconds: float = 2.0, *extra: str) -> Path:
    """Generate an audio fixture with lavfi (no binary fixtures in git)."""
    _ffmpeg("-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", *extra, str(path))
    return path


async def _project(client: AsyncClient, name: str = "Audio") -> str:
    response = await client.post("/api/v1/projects", json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _upload(client: AsyncClient, project_id: str, filename: str, content: bytes, mime: str,
                  asset_type: str = "reference"):
    return await client.post(
        "/api/v1/assets/upload",
        data={"project_id": project_id, "asset_type": asset_type},
        files={"file": (filename, content, mime)},
    )


def _project_files(project_id: str) -> list[Path]:
    root = Path(settings.media_root).resolve() / project_id
    return [path for path in root.rglob("*") if path.is_file()] if root.exists() else []


# --- magic bytes: pure, no FFmpeg needed -----------------------------------------------------


@pytest.mark.parametrize(
    ("content", "mime"),
    [
        (b"ID3\x04\x00\x00\x00\x00\x00\x22TSSE", "audio/mpeg"),
        (b"\xff\xfb\x90\x64" + b"\x00" * 12, "audio/mpeg"),
        (b"RIFF\x24\x08\x00\x00WAVEfmt ", "audio/wav"),
        (b"RIFF\x24\x08\x00\x00WAVEfmt ", "audio/x-wav"),
        (b"\x00\x00\x00\x1cftypM4A \x00\x00\x02\x00M4A isom", "audio/mp4"),
        (b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x00isomM4A ", "audio/mp4"),  # compatible brand
        (b"\xff\xf1\x50\x40\x20\xff\xfc" + b"\x00" * 9, "audio/aac"),
    ],
)
def test_audio_signatures_are_accepted(content: bytes, mime: str) -> None:
    assert LocalAssetStorage.verify_mime_signature(content, mime) == mime


@pytest.mark.parametrize(
    ("content", "mime"),
    [
        (b"ID3\x04\x00\x00\x00\x00\x00\x22TSSE", "audio/wav"),  # MP3 renamed as WAV
        (b"RIFF\x24\x08\x00\x00WEBPVP8 ", "audio/wav"),  # RIFF but not WAVE
        (b"RIFF\x24\x08\x00\x00WAVEfmt ", "audio/mpeg"),
        (b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00isomavc1", "audio/mp4"),  # MP4 video brand only
        (b"\xff\xfb\x90\x64" + b"\x00" * 12, "audio/aac"),  # MPEG layer III is not ADTS
        (b"\x00" * 16, "audio/mpeg"),
        (b"ID3", "audio/mpeg"),  # too short
        (b"OggS\x00\x02" + b"\x00" * 10, "audio/ogg"),  # not on the allowlist
    ],
)
def test_audio_signature_mismatches_are_rejected(content: bytes, mime: str) -> None:
    with pytest.raises(AssetStorageError):
        LocalAssetStorage.verify_mime_signature(content, mime)


# --- upload through the API with real FFprobe -----------------------------------------------


@needs_ffmpeg
@pytest.mark.parametrize(
    ("filename", "mime", "extra"),
    [
        ("bgm.mp3", "audio/mpeg", ()),
        ("bgm.wav", "audio/wav", ()),
        ("bgm.wav", "audio/x-wav", ()),
        ("bgm.m4a", "audio/mp4", ("-c:a", "aac")),
        ("bgm.aac", "audio/aac", ("-c:a", "aac", "-f", "adts")),
    ],
)
async def test_upload_each_allowed_audio_format(
    client: AsyncClient, tmp_path: Path, filename: str, mime: str, extra: tuple[str, ...]
) -> None:
    project_id = await _project(client)
    source = make_sine(tmp_path / filename, 2.0, *extra)

    response = await _upload(client, project_id, filename, source.read_bytes(), mime)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["asset_type"] == "audio"  # stored as audio whatever the form said
    assert body["mime_type"] == mime
    assert body["size_bytes"] == source.stat().st_size


@needs_ffmpeg
async def test_mp3_renamed_as_wav_is_rejected_and_nothing_is_stored(client: AsyncClient, tmp_path: Path) -> None:
    project_id = await _project(client)
    mp3 = make_sine(tmp_path / "song.mp3")

    response = await _upload(client, project_id, "song.wav", mp3.read_bytes(), "audio/wav")

    assert response.status_code == 400
    assert _project_files(project_id) == []


@needs_ffmpeg
@pytest.mark.parametrize(
    ("filename", "mime", "extra", "keep"),
    [
        ("cut.wav", "audio/wav", (), 64),  # header cut before the data chunk
        ("cut.mp3", "audio/mpeg", (), 400),  # ID3 tag only, no two MPEG frames
        ("cut.m4a", "audio/mp4", ("-c:a", "aac"), 0.5),  # moov atom missing
        ("cut.wav", "audio/wav", (), 400),  # a few milliseconds of samples only
    ],
)
async def test_truncated_audio_is_rejected_and_its_file_removed(
    client: AsyncClient, tmp_path: Path, filename: str, mime: str, extra: tuple[str, ...], keep: float
) -> None:
    project_id = await _project(client)
    data = make_sine(tmp_path / filename, 2.0, *extra).read_bytes()
    size = int(len(data) * keep) if keep < 1 else int(keep)

    response = await _upload(client, project_id, filename, data[:size], mime)

    assert response.status_code == 400, response.text
    assert _project_files(project_id) == []


@needs_ffmpeg
async def test_video_only_mp4_declared_as_audio_mp4_is_rejected(client: AsyncClient, tmp_path: Path) -> None:
    project_id = await _project(client)
    video = tmp_path / "video.m4a"
    # The M4A brand passes the magic-byte check; only FFprobe can see there is no audio stream.
    _ffmpeg(
        "-f", "lavfi", "-i", "testsrc=duration=1:size=160x120:rate=24",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-brand", "M4A ", str(video),
    )
    assert video.read_bytes()[8:12] == b"M4A "

    response = await _upload(client, project_id, "video.m4a", video.read_bytes(), "audio/mp4")

    assert response.status_code == 400
    assert "audio stream" in response.json()["detail"]
    assert _project_files(project_id) == []


@needs_ffmpeg
async def test_audio_with_a_codec_not_allowed_for_its_mime_is_rejected(client: AsyncClient, tmp_path: Path) -> None:
    project_id = await _project(client)
    # ADTS AAC starts with 0xFFF, which also satisfies the MPEG frame sync; the codec check catches it.
    adts = make_sine(tmp_path / "x.aac", 2.0, "-c:a", "aac", "-f", "adts")

    response = await _upload(client, project_id, "x.mp3", adts.read_bytes(), "audio/mpeg")

    assert response.status_code == 400
    assert "codec" in response.json()["detail"]
    assert _project_files(project_id) == []


@needs_ffmpeg
async def test_audio_longer_than_the_export_limit_is_rejected(
    client: AsyncClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id = await _project(client)
    monkeypatch.setattr(settings, "export_max_duration_seconds", 1.5)
    source = make_sine(tmp_path / "long.mp3", 3.0)

    response = await _upload(client, project_id, "long.mp3", source.read_bytes(), "audio/mpeg")

    assert response.status_code == 400
    assert "1.5" in response.json()["detail"]
    assert _project_files(project_id) == []


async def test_asset_type_audio_requires_an_audio_mime(client: AsyncClient) -> None:
    project_id = await _project(client)

    response = await _upload(client, project_id, "frame.png", PNG_BYTES, "image/png", asset_type="audio")

    assert response.status_code == 400
    assert _project_files(project_id) == []


async def test_audio_probe_failure_never_leaks_ffprobe_stderr(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from muse_orchestrator.application import services as application_services
    from muse_media.probe import MediaProcessingError

    def failing_probe(*_args, **_kwargs):
        raise MediaProcessingError("ffprobe failed api_key=sk-live-SECRET123456")

    monkeypatch.setattr(application_services, "probe_audio", failing_probe)
    project_id = await _project(client)

    response = await _upload(
        client, project_id, "a.wav", b"RIFF\x24\x08\x00\x00WAVEfmt " + b"\x00" * 64, "audio/wav"
    )

    assert response.status_code == 400
    assert "SECRET123456" not in response.text
    assert _project_files(project_id) == []


# --- GET /api/v1/projects/{project_id}/assets ------------------------------------------------


@needs_ffmpeg
async def test_project_asset_listing_filters_by_type_and_is_project_scoped(
    client: AsyncClient, tmp_path: Path
) -> None:
    project_a = await _project(client, "A")
    project_b = await _project(client, "B")
    wav = make_sine(tmp_path / "a.wav").read_bytes()
    png_a = (await _upload(client, project_a, "frame.png", PNG_BYTES, "image/png")).json()
    audio_a = (await _upload(client, project_a, "a.wav", wav, "audio/wav")).json()
    audio_b = (await _upload(client, project_b, "b.wav", wav, "audio/wav")).json()

    only_audio = await client.get(f"/api/v1/projects/{project_a}/assets", params={"asset_type": "audio"})
    assert only_audio.status_code == 200, only_audio.text
    assert [item["id"] for item in only_audio.json()] == [audio_a["id"]]
    assert only_audio.json()[0]["mime_type"] == "audio/wav"

    everything = await client.get(f"/api/v1/projects/{project_a}/assets")
    assert everything.status_code == 200
    ids = {item["id"] for item in everything.json()}
    assert ids == {png_a["id"], audio_a["id"]}
    assert audio_b["id"] not in ids  # never another project's asset

    paged = await client.get(f"/api/v1/projects/{project_a}/assets", params={"limit": 1, "offset": 1})
    assert paged.status_code == 200
    assert len(paged.json()) == 1


async def test_project_asset_listing_validation_and_unknown_project(client: AsyncClient) -> None:
    project_id = await _project(client)

    assert (await client.get("/api/v1/projects/proj_missing/assets")).status_code == 404
    bad_type = await client.get(f"/api/v1/projects/{project_id}/assets", params={"asset_type": "../etc"})
    assert bad_type.status_code == 422
    assert (await client.get(f"/api/v1/projects/{project_id}/assets", params={"limit": 0})).status_code == 422
    assert (await client.get(f"/api/v1/projects/{project_id}/assets", params={"limit": 201})).status_code == 422
    empty = await client.get(f"/api/v1/projects/{project_id}/assets", params={"asset_type": "audio"})
    assert empty.status_code == 200
    assert empty.json() == []


async def test_project_asset_listing_requires_the_admin_token(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id = await _project(client)
    monkeypatch.setattr(settings, "studio_admin_token", "t0ken-for-listing")

    denied = await client.get(f"/api/v1/projects/{project_id}/assets")
    allowed = await client.get(
        f"/api/v1/projects/{project_id}/assets", headers={"X-Studio-Admin-Token": "t0ken-for-listing"}
    )

    assert denied.status_code == 401
    assert allowed.status_code == 200
