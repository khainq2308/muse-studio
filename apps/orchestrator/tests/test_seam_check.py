"""Seam check: does a take start from the still it was conditioned on? (services/seam_check.py)"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from muse_orchestrator.core.config import settings
from muse_orchestrator.models import domain as d
from muse_orchestrator.services.generation_queue import GenerationQueueService, _BoundaryFrameArtifact
from muse_orchestrator.services.seam_check import SEAM_DRIFT, SEAM_MATCH, measure_seam, seam_verdict
from tests.test_reference_images import _setup, _shots, env  # noqa: F401 - pytest fixture

_HAVE_FFMPEG = bool(shutil.which("ffmpeg"))


@pytest.fixture
def real_ffmpeg() -> None:
    if _HAVE_FFMPEG:
        return
    if os.environ.get("REQUIRE_FFMPEG") == "1":
        pytest.fail("REQUIRE_FFMPEG=1 but ffmpeg is not installed; CI must install it.")
    pytest.skip("ffmpeg is not installed")


def _render(out: Path, source: str, vf: str = "") -> Path:
    """One PNG frame from an FFmpeg test source, optionally filtered."""
    out.parent.mkdir(parents=True, exist_ok=True)
    command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi", "-i", source]
    if vf:
        command += ["-vf", vf]
    subprocess.run([*command, "-frames:v", "1", str(out)], check=True, timeout=60)
    return out


def _still_and_frames(root: Path) -> tuple[Path, Path, Path]:
    """The conditioning still; the video's frame 0 as muse-video returns it (zoomed in about 12% and
    at the video size); and an unrelated picture of the same size."""
    still = _render(root / "still.png", "testsrc2=size=1376x768:rate=1")
    opening = _render(root / "opening.png", f"movie={still}", "crop=iw/1.12:ih/1.12,scale=1216:672")
    other = _render(root / "other.png", "mandelbrot=size=1216x672:rate=1")
    return still, opening, other


def test_the_bands_follow_the_stored_score() -> None:
    assert seam_verdict(None) is None
    assert seam_verdict(SEAM_MATCH) == "match" and seam_verdict(0.9) == "match"
    assert seam_verdict(SEAM_MATCH - 0.01) == "review" and seam_verdict(SEAM_DRIFT) == "review"
    assert seam_verdict(SEAM_DRIFT - 0.01) == "drift"


@pytest.mark.usefixtures("real_ffmpeg")
async def test_a_zoomed_redraw_of_the_still_matches_and_another_picture_does_not(tmp_path: Path) -> None:
    still, opening, other = _still_and_frames(tmp_path)
    assert seam_verdict(await measure_seam(still, opening)) == "match"
    assert seam_verdict(await measure_seam(still, other)) == "drift"
    # Never raises: a missing file is "not measured".
    assert await measure_seam(still, tmp_path / "missing.png") is None
    assert await measure_seam(None, opening) is None


@pytest.mark.usefixtures("real_ffmpeg")
async def test_a_new_video_take_measures_its_seam_and_a_mock_take_does_not(env) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = (await _shots(client, pid))[0]
    root = Path(settings.media_root) / pid / "seam"
    still, opening, _other = _still_and_frames(root)
    async with maker() as session:
        session.add(d.Asset(id="ast_still", project_id=pid, asset_type="reference", filename="still.png",
                            storage_rel_path=f"{pid}/seam/still.png", mime_type="image/png", size_bytes=1,
                            sha256="0" * 64))
        await session.commit()
        task = SimpleNamespace(task_type="video", project_id=pid, history_log=["conditioning_first_frame=ast_still"])
        frames = [_BoundaryFrameArtifact("first", str(opening), 1, "0" * 64)]
        measured = await GenerationQueueService._measure_take_seam(
            session, task, SimpleNamespace(provider_type="muse2api"), frames)
        assert measured is not None and measured[0] == "ast_still" and seam_verdict(measured[1]) == "match"
        # Mock frames are demo pictures; a take without a first frame has no seam.
        assert await GenerationQueueService._measure_take_seam(
            session, task, SimpleNamespace(provider_type="mock"), frames) is None
        no_frame = SimpleNamespace(task_type="video", project_id=pid, history_log=["conditioning_first_frame=none"])
        assert await GenerationQueueService._measure_take_seam(
            session, no_frame, SimpleNamespace(provider_type="muse2api"), frames) is None
    assert shot["id"]


@pytest.mark.usefixtures("real_ffmpeg")
async def test_the_seam_of_an_existing_take_can_be_checked_again(env) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shots = await _shots(client, pid)
    shot_id, other_shot_id = shots[0]["id"], shots[1]["id"]
    root = Path(settings.media_root) / pid / "seam"
    _still_and_frames(root)
    async with maker() as session:
        for asset_id, name in (("ast_still", "still"), ("ast_open", "opening"), ("ast_other", "other")):
            session.add(d.Asset(id=asset_id, project_id=pid, asset_type="reference", filename=f"{name}.png",
                                storage_rel_path=f"{pid}/seam/{name}.png", mime_type="image/png", size_bytes=1,
                                sha256="0" * 64))
        session.add(d.Asset(id="ast_clip", project_id=pid, asset_type="video", filename="v.mp4",
                            storage_rel_path=f"{pid}/seam/v.mp4", mime_type="video/mp4", size_bytes=1, sha256="0" * 64))
        await session.flush()
        for n, (frame, history) in enumerate(
            (("ast_open", ["conditioning_first_frame=ast_still"]), ("ast_other", ["conditioning_first_frame=ast_still"]),
             ("ast_open", ["conditioning_first_frame=none"])), start=1):
            session.add(d.GenerationTaskRecord(id=f"tsk_{n}", project_id=pid, shot_id=shot_id, connection_id=cid,
                                               model_id="m", idempotency_key=f"k{n}", history_log=history,
                                               state=d.QueueTaskState.SUCCEEDED, take_id=f"tk_{n}"))
            await session.flush()
            session.add(d.ShotTakeRecord(id=f"tk_{n}", project_id=pid, shot_id=shot_id, take_number=n,
                                         task_id=f"tsk_{n}", asset_id="ast_clip", model_id="m", prompt_hash="h",
                                         first_frame_asset_id=frame))
        await session.commit()

    url = f"/api/v1/queue/shots/{shot_id}/takes"
    listed = {t["id"]: t for t in (await client.get(url)).json()}
    # Takes made before the check (or never measured) say so instead of guessing.
    assert listed["tk_1"]["seam_verdict"] is None and listed["tk_1"]["seam_similarity"] is None

    matched = await client.post(f"{url}/tk_1/seam-check")
    assert matched.status_code == 200, matched.text
    body = matched.json()
    assert body["seam_verdict"] == "match" and body["seam_similarity"] >= SEAM_MATCH
    assert body["seam_reference_asset_id"] == "ast_still"
    drifted = (await client.post(f"{url}/tk_2/seam-check")).json()
    assert drifted["seam_verdict"] == "drift" and drifted["seam_similarity"] < SEAM_DRIFT
    # Stored: the list now carries the result.
    listed = {t["id"]: t for t in (await client.get(url)).json()}
    assert listed["tk_1"]["seam_verdict"] == "match" and listed["tk_2"]["seam_verdict"] == "drift"

    no_still = await client.post(f"{url}/tk_3/seam-check")
    assert no_still.status_code == 409 and "khung đầu" in no_still.json()["detail"]
    wrong_shot = await client.post(f"/api/v1/queue/shots/{other_shot_id}/takes/tk_1/seam-check")
    assert wrong_shot.status_code == 404
