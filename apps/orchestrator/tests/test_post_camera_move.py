"""Push-ins and pull-outs made at export with a still camera in the video (services/post_camera_move.py)."""
from __future__ import annotations

import subprocess
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest

from muse_orchestrator.application import pipeline_service, timeline_assembly_service
from muse_orchestrator.core.config import settings
from muse_orchestrator.services.generation_guards import ConditioningFrame, request_snapshot_entry
from muse_orchestrator.services.generation_queue import _post_move_snapshot
from muse_orchestrator.services.post_camera_move import (
    PostCameraMove,
    from_snapshot,
    move_direction,
    post_camera_move,
    scale_filter,
)
from muse_orchestrator.services.prompt_compiler import (
    CharacterLock,
    LocationLock,
    PromptCompiler,
    ShotSpec,
    StyleBibleLock,
    motion_prompt,
)
from muse_orchestrator.services.timeline_service import ExportClip, TimelineValidationService

from .test_timeline_export import needs_ffmpeg, real_ffmpeg  # noqa: F401 (fixture used by needs_ffmpeg)

SHOT = ShotSpec(
    shot_id="s", scene_id="c", sequence_index=1, subject_ids=["char_akira"], location_id="loc_platform",
    shot_size="close_up", camera_angle="high", camera_motion="push_in slow", composition="",
    action="0–2s Akira turns the ticket", action_start="", action_end="", continuity_notes="",
    duration_seconds=5,
)
CHARS = {"char_akira": CharacterLock("char_akira", "Akira", "", "")}


@pytest.mark.parametrize(
    ("motion", "expected"),
    [
        ("push_in slow", "in"), ("Push-in", "in"), ("dolly in", "in"), ("zoom in fast", "in"),
        ("tracking forward", "in"), ("pull out", "out"), ("dolly_back", "out"), ("zoom out", "out"),
        ("slow push-in", "in"), ("push in very slow", "in"),
        ("static", None), ("pan left slow", None), ("dolly left", None), ("tracking right", None), ("", None),
        ("push in and pan left", None), ("zoom", None),
    ],
)
def test_only_moves_toward_or_away_from_the_subject_count(motion: str, expected: str | None) -> None:
    assert move_direction(motion) == expected


def test_frame_chained_shots_keep_the_models_move() -> None:
    assert post_camera_move("push_in slow", feeds_frame_chain=False) == PostCameraMove("in")
    assert post_camera_move("push_in slow", feeds_frame_chain=True) is None
    # A pull-out made at export would open the chained shot at 1.15 against the raw upstream frame.
    assert post_camera_move("pull out", feeds_frame_chain=False, frame_chained=True) is None


def test_a_recorded_move_is_validated_before_it_is_trusted() -> None:
    assert from_snapshot({"direction": "out", "scale": 1.15}) == PostCameraMove("out", 1.15)
    for bad in (None, "in", {"direction": "up", "scale": 1.15}, {"direction": "in", "scale": True},
                {"direction": "in", "scale": 1.0}, {"direction": "in", "scale": 3}, {"direction": "in", "scale": "1.2"},
                {"direction": "in", "scale": float("nan")}):
        assert from_snapshot(bad) is None


def test_the_filter_scales_evenly_and_crops_to_the_frame() -> None:
    text = scale_filter(PostCameraMove("in"), 5.0, 1920, 1080)
    assert "eval=frame" in text and "crop=1920:1080" in text
    assert "(1.0000+(0.1500)*min(t,5.000)/5.000)" in text
    assert "(1.1500+(-0.1500)*min(t,4.000)/4.000)" in scale_filter(PostCameraMove("out"), 4.0, 1080, 1920)
    with pytest.raises(ValueError):
        scale_filter(PostCameraMove("in"), 0.0, 1920, 1080)
    with pytest.raises(ValueError):
        scale_filter(PostCameraMove("in", 2.0), 5.0, 1920, 1080)


def test_the_motion_prompt_asks_for_a_still_camera_when_the_export_moves_it() -> None:
    moved = motion_prompt(replace(SHOT, post_camera_move="in"), "", [], False, CHARS)
    assert "the camera does not move, zoom or push in" in moved
    assert "Camera: the camera stays still and keeps the framing of the first frame." in moved
    assert "push in slow" not in moved
    assert "push in slow" in motion_prompt(SHOT, "", [], False, CHARS)


def _compile(spec: ShotSpec):
    return PromptCompiler.compile_and_lint(
        shot=spec, style=StyleBibleLock("2D anime", "clean", "navy", []), characters=CHARS,
        locations={"loc_platform": LocationLock("loc_platform", "Platform", "", "", "night")},
        available_assets=set(),
    )


def test_the_operator_is_told_the_move_is_made_at_export() -> None:
    codes = {i.code: i for i in _compile(replace(SHOT, post_camera_move="in")).lint_issues}
    assert codes["POST_CAMERA_MOVE"].severity == "info"
    assert "POST_CAMERA_MOVE" not in {i.code for i in _compile(SHOT).lint_issues}


def test_the_setting_turns_export_moves_off(monkeypatch: pytest.MonkeyPatch) -> None:
    assert pipeline_service._post_move_direction("push_in slow", False) == "in"
    assert pipeline_service._post_move_direction("push_in slow", True) == ""
    assert pipeline_service._post_move_direction(None, False) == ""
    assert pipeline_service._post_move_direction("push_in slow", False, True) == ""
    monkeypatch.setattr(settings, "post_camera_moves", False)
    assert pipeline_service._post_move_direction("push_in slow", False) == ""


def test_the_task_snapshot_records_the_move_the_prompt_was_written_for() -> None:
    shot = SimpleNamespace(camera_motion="push_in slow", lint_report_json=[{"code": "POST_CAMERA_MOVE"}],
                           duration_seconds=5, aspect_ratio="16:9")
    assert _post_move_snapshot(shot) == {"direction": "in", "scale": 1.15}
    assert _post_move_snapshot(SimpleNamespace(camera_motion="push_in slow", lint_report_json=[])) is None
    entry = request_snapshot_entry(shot, ConditioningFrame("ast_1", "operator"), prompt_mode="motion",
                                   post_camera_move=_post_move_snapshot(shot))
    assert '"post_camera_move": {"direction": "in", "scale": 1.15}' in entry
    assert "post_camera_move" not in request_snapshot_entry(shot, ConditioningFrame("ast_1", "operator"))


class _Repo:
    """Just enough of StudioRepository for resolve_export_clips."""

    def __init__(self, rows, takes, tasks, shots, assets) -> None:
        self.rows, self.takes, self.tasks, self.shots, self.assets = rows, takes, tasks, shots, assets

    async def list_timeline_clips(self, _sequence_id):
        return self.rows

    async def get_timeline_shot_take(self, take_id):
        return self.takes.get(take_id)

    async def get_generation_task(self, task_id):
        return self.tasks.get(task_id)

    async def get_shot(self, shot_id):
        return self.shots.get(shot_id)

    async def get_asset(self, asset_id):
        return self.assets.get(asset_id)


def _row(order: int, shot_id: str, take_id: str) -> SimpleNamespace:
    return SimpleNamespace(
        order_index=order, shot_id=shot_id, take_id=take_id, asset_id=None, effective_duration_seconds=5.0,
        trim_start_seconds=0.0, transition_type="hard_cut", transition_duration_seconds=0.0,
        start_time_seconds=None, volume=1.0, fade_in_seconds=0.0, fade_out_seconds=0.0,
    )


@pytest.mark.asyncio
async def test_export_applies_the_recorded_move_unless_the_next_shot_chains_from_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "media_root", str(tmp_path))
    for name in ("a.mp4", "b.mp4", "c.mp4"):
        (tmp_path / name).write_bytes(b"x")
    snap = request_snapshot_entry(
        SimpleNamespace(duration_seconds=5, aspect_ratio="16:9"), ConditioningFrame("ast_f", "operator"),
        prompt_mode="motion", post_camera_move={"direction": "in", "scale": 1.15},
    )
    repo = _Repo(
        rows=[_row(0, "sh_a", "tk_a"), _row(1, "sh_b", "tk_b"), _row(2, "sh_c", "tk_c")],
        takes={
            k: SimpleNamespace(project_id="p", asset_id=f"as_{k[-1]}", task_id=f"t_{k[-1]}")
            for k in ("tk_a", "tk_b", "tk_c")
        },
        tasks={
            "t_a": SimpleNamespace(history_log=[snap]),
            "t_b": SimpleNamespace(history_log=[snap]),
            "t_c": SimpleNamespace(history_log=[]),
        },
        # sh_c is frame-chained from sh_b, so sh_b's take must keep its raw last frame.
        shots={
            "sh_a": SimpleNamespace(continuity_mode="standard", previous_shot_id=None),
            "sh_b": SimpleNamespace(continuity_mode="standard", previous_shot_id=None),
            "sh_c": SimpleNamespace(continuity_mode="frame_chain", previous_shot_id="sh_b"),
        },
        assets={
            f"as_{x}": SimpleNamespace(project_id="p", mime_type="video/mp4", storage_rel_path=f"{x}.mp4")
            for x in "abc"
        },
    )
    clips, unresolved = await timeline_assembly_service.resolve_export_clips(repo, "p", "seq")
    assert unresolved == []
    assert [(c.post_move_direction, c.post_move_scale) for c in clips] == [("in", 1.15), ("", 1.0), ("", 1.0)]


def _box_video(path: Path) -> None:
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
         "color=c=black:s=640x360:r=24:d=2,drawbox=x=220:y=80:w=200:h=200:color=white:t=fill",
         "-pix_fmt", "yuv420p", "-c:v", "libx264", str(path)],
        check=True, timeout=60,
    )


def _row_width(video: str, frame: int, width: int, height: int) -> int:
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", video, "-vf", f"select=eq(n\\,{frame}),format=gray",
         "-frames:v", "1", "-f", "rawvideo", "-"],
        check=True, capture_output=True, timeout=60,
    ).stdout
    row = raw[(height // 2) * width:(height // 2 + 1) * width]
    return sum(1 for value in row if value > 128)


@needs_ffmpeg
def test_a_real_export_scales_the_clip_evenly(tmp_path: Path) -> None:
    source = tmp_path / "box.mp4"
    _box_video(source)
    clip = ExportClip(path=str(source), effective_duration=2.0, post_move_direction="in", post_move_scale=1.15)
    out_path, _size, _sha, _args, meta = TimelineValidationService.render_and_probe_mp4(
        output_dir=str(tmp_path / "out"), export_id="exp_move", fps=24, resolution="1920x1080", clips=[clip],
    )
    assert meta["valid"] is True
    first, last = _row_width(out_path, 0, 1920, 1080), _row_width(out_path, 47, 1920, 1080)
    # The 200 px box fills 600 px at 1080p; it ends about 15% wider (at t = 47/24 s of 2 s).
    assert first == pytest.approx(600, abs=6)
    assert last / first == pytest.approx(1 + 0.15 * (47 / 24) / 2, abs=0.01)


@pytest.mark.asyncio
async def test_an_unscheduled_automatic_check_does_not_stay_queued(monkeypatch: pytest.MonkeyPatch) -> None:
    from muse_orchestrator.workers import queue_worker

    released: list[list[str]] = []

    class FakeService:
        def __init__(self, _repo) -> None:
            pass

        async def stage_after_first_frames(self, _states):
            return {"p": ["sh_1", "sh_2"]}

        async def release_unscheduled(self, shot_ids):
            released.append(shot_ids)

    async def refuse(*_args):
        raise ConnectionError("redis down")

    monkeypatch.setattr(queue_worker, "FrameQcService", FakeService)
    monkeypatch.setattr(queue_worker, "enqueue_frame_qc_batch", refuse)
    await queue_worker._check_new_first_frames({"redis": object()}, object(), {"rij_1": "succeeded"})
    assert released == [["sh_1", "sh_2"]]
