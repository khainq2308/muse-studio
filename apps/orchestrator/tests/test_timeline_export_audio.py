"""Export audio: clip audio bed + background-music tracks mixed by FFmpeg and verified.

Plan tests are pure (no FFmpeg). Render tests use real FFmpeg on lavfi-generated inputs and
measure the output with FFprobe / volumedetect; they skip without FFmpeg locally and fail
when REQUIRE_FFMPEG=1 (CI).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from muse_orchestrator.services import timeline_service
from muse_orchestrator.services.timeline_service import (
    ExportAudioTrack,
    ExportClip,
    ExportError,
    TimelineValidationService,
)

_HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
# Audio and video of one export may differ by about one video frame plus one AAC frame
# (1024 samples at 44.1 kHz = 23 ms) after encoding; 0.1 s still catches a dropped or
# doubled segment (every segment in these tests is >= 1 s).
_AV_SYNC_TOLERANCE_SECONDS = 0.1
# Generated sine fixtures peak at about -18 dBFS; anything above -40 dB is clearly audible
# and digital silence encodes to -91 dB.
_AUDIBLE_DB = -40.0
_SILENT_DB = -80.0


@pytest.fixture
def real_ffmpeg() -> None:
    if _HAVE_FFMPEG:
        return
    if os.environ.get("REQUIRE_FFMPEG") == "1":
        pytest.fail("REQUIRE_FFMPEG=1 but ffmpeg/ffprobe are not installed; CI must install them.")
    pytest.skip("ffmpeg and ffprobe are not installed")


needs_ffmpeg = pytest.mark.usefixtures("real_ffmpeg")


def _clip(path: str = "/m/a.mp4", duration: float = 3.0, *, trim: float = 0.0, kind: str = "hard_cut",
          transition: float = 0.0, start: float | None = None, volume: float = 1.0,
          fade_in: float = 0.0, fade_out: float = 0.0) -> ExportClip:
    return ExportClip(
        path=path, effective_duration=duration, trim_start=trim, transition_type=kind,
        transition_duration=transition, start_time=start, volume=volume, fade_in=fade_in, fade_out=fade_out,
    )


def _graph(plan) -> str:
    return plan.args[plan.args.index("-filter_complex") + 1]


# --- plan: pure -------------------------------------------------------------------------------


def test_plan_without_audio_sources_maps_a_silent_bed_of_the_timeline_length() -> None:
    plan = TimelineValidationService.build_export_plan(
        [_clip("/m/a.mp4", 3.0), _clip("/m/b.mp4", 2.0, start=3.0)], "/o/out.mp4", 24, "320x240"
    )

    graph = _graph(plan)
    assert "anullsrc" in graph and "concat=n=2:v=0:a=1" in graph
    assert "atrim=duration=3.000" in graph and "atrim=duration=2.000" in graph
    assert plan.expects_audible_audio is False
    assert plan.clip_has_audio == [False, False]
    assert "anullsrc" not in plan.args[: plan.args.index("-filter_complex")]  # generated in-graph
    assert plan.args[plan.args.index("-map", plan.args.index("-map") + 1) + 1] == "[aout]"


def test_plan_background_music_loops_trims_fades_and_mixes() -> None:
    plan = TimelineValidationService.build_export_plan(
        [_clip("/m/a.mp4", 4.0)], "/o/out.mp4", 24, "320x240",
        audio_tracks=[ExportAudioTrack(path="/m/bgm.mp3", volume=0.8, fade_in=0.5, fade_out=1.0)],
    )

    args, graph = plan.args, _graph(plan)
    bgm_at = args.index("/m/bgm.mp3")
    assert args[bgm_at - 5: bgm_at - 3] == ["-stream_loop", "-1"]
    assert "atrim=end=4.000" in graph
    assert "volume=0.8000" in graph
    assert "afade=t=in:st=0:d=0.500" in graph
    assert "afade=t=out:st=3.000:d=1.000" in graph
    assert "amix=inputs=2:duration=first:dropout_transition=0:normalize=0" in graph
    assert "alimiter=" in graph
    assert plan.expects_audible_audio is True
    assert "audio_tracks_mixed" in plan.notes


def test_plan_cross_dissolve_uses_acrossfade_of_the_same_length_as_xfade() -> None:
    plan = TimelineValidationService.build_export_plan(
        [_clip("/m/a.mp4", 3.0), _clip("/m/b.mp4", 3.0, kind="cross_dissolve", transition=0.75, start=2.25)],
        "/o/out.mp4", 24, "320x240",
    )

    graph = _graph(plan)
    assert "xfade=transition=fade:duration=0.750" in graph
    assert "acrossfade=d=0.750" in graph
    assert plan.expected_duration == 5.25


def test_plan_keeps_hostile_audio_paths_and_names_out_of_the_filter_graph() -> None:
    hostile = "/m/x';amovie=/etc/passwd[a];[a]volume=9.mp3"
    plan = TimelineValidationService.build_export_plan(
        [_clip("/m/a.mp4", 2.0)], "/o/out.mp4", 24, "320x240",
        audio_tracks=[ExportAudioTrack(path=hostile)],
    )

    assert hostile in plan.args
    assert hostile not in _graph(plan)
    assert "amovie" not in _graph(plan) and "passwd" not in _graph(plan)


@pytest.mark.parametrize("field", ["volume", "fade_in", "fade_out"])
def test_plan_rejects_non_finite_audio_numbers(field: str) -> None:
    track = ExportAudioTrack(path="/m/bgm.mp3", **{field: float("nan")})
    with pytest.raises(ExportError):
        TimelineValidationService.build_export_plan(
            [_clip("/m/a.mp4", 2.0)], "/o/out.mp4", 24, "320x240", audio_tracks=[track]
        )


def test_plan_clamps_out_of_range_volumes_and_fades() -> None:
    plan = TimelineValidationService.build_export_plan(
        [_clip("/m/a.mp4", 2.0)], "/o/out.mp4", 24, "320x240",
        audio_tracks=[ExportAudioTrack(path="/m/bgm.mp3", volume=50.0, fade_in=99.0, fade_out=-3.0)],
    )

    graph = _graph(plan)
    assert "volume=2.0000" in graph  # same ceiling as the API (le=2.0)
    assert "afade=t=in:st=0:d=2.000" in graph  # never longer than the timeline
    # Only the film's own fade-out at the end, none on the clip.
    assert graph.count("afade=t=out") == 1 and "afade=t=out:st=1.400:d=0.6,alimiter" in graph


def test_plan_rejects_too_many_audio_tracks() -> None:
    tracks = [ExportAudioTrack(path=f"/m/{index}.mp3") for index in range(timeline_service.MAX_EXPORT_AUDIO_TRACKS + 1)]
    with pytest.raises(ExportError):
        TimelineValidationService.build_export_plan(
            [_clip("/m/a.mp4", 2.0)], "/o/out.mp4", 24, "320x240", audio_tracks=tracks
        )


def test_plan_zero_volume_music_is_not_expected_to_be_audible() -> None:
    plan = TimelineValidationService.build_export_plan(
        [_clip("/m/a.mp4", 2.0)], "/o/out.mp4", 24, "320x240",
        audio_tracks=[ExportAudioTrack(path="/m/bgm.mp3", volume=0.0)],
    )
    assert plan.expects_audible_audio is False


def test_plan_clip_audio_alone_does_not_require_audibility(monkeypatch: pytest.MonkeyPatch) -> None:
    # Clip audio may legitimately be digitally silent (a quiet take, a muted camera track);
    # only an unmuted music/voice track mixed into the export makes silence a failure.
    monkeypatch.setattr(timeline_service.shutil, "which", lambda _name: "/usr/bin/ffprobe")
    monkeypatch.setattr(timeline_service.os.path, "isfile", lambda _path: True)
    monkeypatch.setattr(
        TimelineValidationService, "_probe_source_streams",
        classmethod(lambda cls, path, timeout: (True, 10.0, True)),
    )

    clip_only = TimelineValidationService.build_export_plan(
        [_clip("/m/a.mp4", 2.0)], "/o/out.mp4", 24, "320x240"
    )
    with_music = TimelineValidationService.build_export_plan(
        [_clip("/m/a.mp4", 2.0)], "/o/out.mp4", 24, "320x240",
        audio_tracks=[ExportAudioTrack(path="/m/bgm.mp3", volume=0.5)],
    )

    assert clip_only.clip_has_audio == [True]
    assert "clip_audio_mixed" in clip_only.notes
    assert clip_only.expects_audible_audio is False
    assert with_music.expects_audible_audio is True


# --- real FFmpeg helpers ----------------------------------------------------------------------


def _ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", *args], check=True, timeout=120)


def _video(path: Path, seconds: float, *, tone: int | None = None, silent_audio: bool = False) -> str:
    """testsrc video; with ``tone`` it also carries a sine audio stream of the same length,
    with ``silent_audio`` an audio stream of digital silence."""
    args = ["-f", "lavfi", "-i", f"testsrc=duration={seconds}:size=320x240:rate=24"]
    if tone is not None:
        args += ["-f", "lavfi", "-i", f"sine=frequency={tone}:duration={seconds}", "-c:a", "aac", "-shortest"]
    elif silent_audio:
        args += ["-f", "lavfi", "-t", f"{seconds}", "-i", "anullsrc=r=44100:cl=stereo", "-c:a", "aac", "-shortest"]
    _ffmpeg(*args, "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path))
    return str(path)


def _music(path: Path, seconds: float, *, silent: bool = False) -> str:
    source = "anullsrc=r=44100:cl=stereo" if silent else "sine=frequency=330"
    _ffmpeg("-f", "lavfi", "-t", f"{seconds}", "-i", source, str(path))
    return str(path)


def _max_volume(path: str, start: float, duration: float) -> float:
    result = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostdin", "-ss", f"{start}", "-t", f"{duration}", "-i", path,
         "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"],
        capture_output=True, text=True, check=True, timeout=60,
    )
    match = re.search(r"max_volume:\s*(-?[\d.]+|-inf) dB", result.stderr)
    assert match, result.stderr[-400:]
    return float("-inf") if match.group(1) == "-inf" else float(match.group(1))


def _stream_durations(path: str) -> tuple[float, float]:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", path],
        capture_output=True, text=True, check=True, timeout=60,
    )
    streams = json.loads(result.stdout)["streams"]
    video = next(float(s["duration"]) for s in streams if s["codec_type"] == "video")
    audio = next(float(s["duration"]) for s in streams if s["codec_type"] == "audio")
    return video, audio


def _render(tmp_path: Path, clips: list[ExportClip], export_id: str, **kwargs):
    return TimelineValidationService.render_and_probe_mp4(
        output_dir=str(tmp_path / "out"), export_id=export_id, fps=24, resolution="320x240", clips=clips, **kwargs
    )


# --- real FFmpeg renders ----------------------------------------------------------------------


@needs_ffmpeg
def test_render_short_background_music_loops_to_the_timeline_end(tmp_path: Path) -> None:
    clip = _video(tmp_path / "a.mp4", 4)
    bgm = _music(tmp_path / "bgm.mp3", 1.5)

    out, _size, _sha, _args, meta = _render(
        tmp_path, [_clip(clip, 4.0)], "exp_loop", audio_tracks=[ExportAudioTrack(path=bgm)]
    )

    assert meta["valid"] is True
    assert abs(meta["audio_duration_seconds"] - 4.0) <= _AV_SYNC_TOLERANCE_SECONDS
    # The music file ends at 1.5 s; sound after 3 s exists only because it looped.
    assert _max_volume(out, 3.0, 0.8) > _AUDIBLE_DB
    assert meta["audio_max_volume_db"] > -60


@needs_ffmpeg
def test_render_long_background_music_is_trimmed_to_the_timeline(tmp_path: Path) -> None:
    clip = _video(tmp_path / "a.mp4", 3)
    bgm = _music(tmp_path / "bgm.wav", 10.0)

    out, _size, _sha, _args, meta = _render(
        tmp_path, [_clip(clip, 3.0)], "exp_trim", audio_tracks=[ExportAudioTrack(path=bgm)]
    )

    video_duration, audio_duration = _stream_durations(out)
    assert abs(meta["duration_seconds"] - 3.0) <= _AV_SYNC_TOLERANCE_SECONDS
    assert abs(audio_duration - 3.0) <= _AV_SYNC_TOLERANCE_SECONDS
    assert abs(audio_duration - video_duration) <= _AV_SYNC_TOLERANCE_SECONDS


@needs_ffmpeg
def test_render_background_music_fades_in_and_out(tmp_path: Path) -> None:
    clip = _video(tmp_path / "a.mp4", 4)
    bgm = _music(tmp_path / "bgm.mp3", 6.0)

    out, *_ = _render(
        tmp_path, [_clip(clip, 4.0)], "exp_fades",
        audio_tracks=[ExportAudioTrack(path=bgm, volume=1.0, fade_in=1.5, fade_out=1.5)],
    )

    middle = _max_volume(out, 1.8, 0.4)
    assert middle > _AUDIBLE_DB
    assert _max_volume(out, 0.0, 0.1) < middle - 12  # still fading in
    assert _max_volume(out, 3.85, 0.1) < middle - 12  # nearly faded out


@needs_ffmpeg
def test_render_mixes_clip_audio_and_keeps_a_silent_clip_silent(tmp_path: Path) -> None:
    silent_clip = _video(tmp_path / "silent.mp4", 2)
    loud_clip = _video(tmp_path / "loud.mp4", 2, tone=880)

    out, _size, _sha, _args, meta = _render(
        tmp_path, [_clip(silent_clip, 2.0), _clip(loud_clip, 2.0, start=2.0)], "exp_clip_audio"
    )

    assert meta["valid"] is True
    # Clip audio alone never makes silence a failure (it may legitimately be silent).
    assert meta["expects_audible_audio"] is False
    assert meta["clip_has_audio"] == [False, True]
    video_duration, audio_duration = _stream_durations(out)
    assert abs(audio_duration - 4.0) <= _AV_SYNC_TOLERANCE_SECONDS
    assert abs(audio_duration - video_duration) <= _AV_SYNC_TOLERANCE_SECONDS
    assert _max_volume(out, 0.0, 1.8) < _SILENT_DB  # clip without audio: silence of its length
    assert _max_volume(out, 2.2, 1.6) > _AUDIBLE_DB  # clip audio mixed in


@needs_ffmpeg
def test_render_clip_audio_follows_the_trim(tmp_path: Path) -> None:
    # Source: 2 s of tone then 2 s of silence; trimming 2 s off the start leaves silence.
    tone = _video(tmp_path / "tone.mp4", 2, tone=440)
    silence = _video(tmp_path / "quiet.mp4", 2)
    _ffmpeg("-i", tone, "-f", "lavfi", "-t", "2", "-i", "anullsrc=r=44100:cl=stereo", "-i", silence,
            "-filter_complex", "[0:v][0:a][2:v][1:a]concat=n=2:v=1:a=1[v][a]", "-map", "[v]", "-map", "[a]",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(tmp_path / "joined.mp4"))

    out, *_ = _render(
        tmp_path, [_clip(str(tmp_path / "joined.mp4"), 1.5, trim=2.2), _clip(tone, 1.5, start=1.5)], "exp_trim_audio"
    )

    assert _max_volume(out, 0.0, 1.3) < _SILENT_DB
    assert _max_volume(out, 1.7, 1.1) > _AUDIBLE_DB


@needs_ffmpeg
def test_render_cross_dissolve_keeps_audio_and_video_in_sync(tmp_path: Path) -> None:
    first = _video(tmp_path / "a.mp4", 3, tone=440)
    second = _video(tmp_path / "b.mp4", 3, tone=660)

    out, _size, _sha, _args, meta = _render(
        tmp_path,
        [_clip(first, 3.0), _clip(second, 3.0, kind="cross_dissolve", transition=1.0, start=2.0)],
        "exp_dissolve_audio",
    )

    assert meta["valid"] is True
    video_duration, audio_duration = _stream_durations(out)
    assert abs(video_duration - 5.0) <= _AV_SYNC_TOLERANCE_SECONDS
    assert abs(audio_duration - 5.0) <= _AV_SYNC_TOLERANCE_SECONDS
    assert abs(audio_duration - video_duration) <= _AV_SYNC_TOLERANCE_SECONDS


@needs_ffmpeg
def test_render_title_card_offsets_clip_audio(tmp_path: Path) -> None:
    clip = _video(tmp_path / "a.mp4", 2, tone=440)

    out, _size, _sha, _args, meta = _render(
        tmp_path, [_clip(clip, 2.0)], "exp_title_audio", title_card={"title": "Intro", "duration_seconds": 1.0}
    )

    assert meta["valid"] is True
    assert abs(meta["audio_duration_seconds"] - 3.0) <= _AV_SYNC_TOLERANCE_SECONDS
    assert _max_volume(out, 0.0, 0.9) < _SILENT_DB  # the title card is silent
    assert _max_volume(out, 1.1, 1.7) > _AUDIBLE_DB  # clip audio starts after the title


@needs_ffmpeg
def test_render_without_any_audio_source_succeeds_with_a_silent_track(tmp_path: Path) -> None:
    clip = _video(tmp_path / "a.mp4", 2)

    out, _size, _sha, _args, meta = _render(tmp_path, [_clip(clip, 2.0)], "exp_silent_ok")

    assert meta["valid"] is True
    assert meta["expects_audible_audio"] is False
    assert "audio_max_volume_db" not in meta  # volumedetect only runs when sound is expected
    assert _max_volume(out, 0.0, 2.0) < _SILENT_DB


@needs_ffmpeg
def test_render_fails_when_expected_audio_comes_out_silent(tmp_path: Path) -> None:
    clip = _video(tmp_path / "a.mp4", 2)
    silent_music = _music(tmp_path / "silence.mp3", 3.0, silent=True)
    out_dir = tmp_path / "out"

    with pytest.raises(ExportError) as excinfo:
        _render(tmp_path, [_clip(clip, 2.0)], "exp_expected_loud", audio_tracks=[ExportAudioTrack(path=silent_music)])

    assert "silent" in excinfo.value.message
    assert excinfo.value.probe_meta["audio_max_volume_db"] <= -60
    assert not (out_dir / "exp_expected_loud.mp4").exists()


@needs_ffmpeg
def test_render_music_track_without_an_audio_stream_fails_before_ffmpeg(tmp_path: Path) -> None:
    clip = _video(tmp_path / "a.mp4", 2)
    not_audio = _video(tmp_path / "video_only.mp4", 2)

    with pytest.raises(ExportError) as excinfo:
        _render(tmp_path, [_clip(clip, 2.0)], "exp_bgm_no_audio", audio_tracks=[ExportAudioTrack(path=not_audio)])

    assert "Audio track #1 has no audio stream" in excinfo.value.message
    assert excinfo.value.ffmpeg_args == []  # refused while planning, FFmpeg never ran


@needs_ffmpeg
def test_render_clip_with_a_digitally_silent_audio_stream_exports(tmp_path: Path) -> None:
    # Regression: a source with an audio stream of pure silence used to make the plan expect
    # audible sound, so volumedetect failed the export unless the clip volume was 0.
    clip = _video(tmp_path / "quiet_take.mp4", 2, silent_audio=True)

    out, _size, _sha, _args, meta = _render(tmp_path, [_clip(clip, 2.0)], "exp_silent_clip_audio")

    assert meta["valid"] is True
    assert meta["clip_has_audio"] == [True]
    assert meta["expects_audible_audio"] is False
    assert abs(meta["audio_duration_seconds"] - 2.0) <= _AV_SYNC_TOLERANCE_SECONDS
    assert _max_volume(out, 0.0, 2.0) < _SILENT_DB


@needs_ffmpeg
def test_render_silent_clip_audio_with_audible_music_succeeds(tmp_path: Path) -> None:
    clip = _video(tmp_path / "quiet_take.mp4", 2, silent_audio=True)
    bgm = _music(tmp_path / "bgm.wav", 3.0)

    out, _size, _sha, _args, meta = _render(
        tmp_path, [_clip(clip, 2.0)], "exp_silent_clip_loud_bgm", audio_tracks=[ExportAudioTrack(path=bgm)]
    )

    assert meta["valid"] is True
    assert meta["expects_audible_audio"] is True
    assert meta["audio_max_volume_db"] > -60


@needs_ffmpeg
def test_render_silent_music_over_silent_clip_audio_still_fails(tmp_path: Path) -> None:
    clip = _video(tmp_path / "quiet_take.mp4", 2, silent_audio=True)
    silent_music = _music(tmp_path / "silence.wav", 3.0, silent=True)

    with pytest.raises(ExportError) as excinfo:
        _render(
            tmp_path, [_clip(clip, 2.0)], "exp_silent_everything",
            audio_tracks=[ExportAudioTrack(path=silent_music)],
        )

    assert "silent" in excinfo.value.message
    assert not (tmp_path / "out" / "exp_silent_everything.mp4").exists()


def _integrated_lufs(path: str) -> float:
    result = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostdin", "-i", path, "-map", "0:a:0", "-af", "ebur128=framelog=quiet",
         "-f", "null", "-"], capture_output=True, text=True, check=True, timeout=60,
    )
    match = re.findall(r"I:\s*(-?[\d.]+) LUFS", result.stderr)
    assert match, result.stderr[-400:]
    return float(match[-1])


@needs_ffmpeg
def test_render_brings_quiet_clip_audio_to_the_target_loudness(tmp_path: Path) -> None:
    # 2026-12-18: a 30 s film of muse.ai clips measured -19 LUFS with a 26 LU range.
    quiet = tmp_path / "quiet.mp4"
    _ffmpeg("-f", "lavfi", "-i", "testsrc=duration=4:size=320x240:rate=24", "-f", "lavfi",
            "-i", "sine=frequency=440:duration=4,volume=0.03", "-c:a", "aac", "-shortest",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", str(quiet))
    assert _integrated_lufs(str(quiet)) < -30

    out, _size, _sha, _args, meta = _render(tmp_path, [_clip(str(quiet), 4.0)], "exp_loud")

    assert meta["valid"] is True
    assert meta["loudness"]["applied"] is True and meta["loudness"]["input_lufs"] < -30
    assert abs(_integrated_lufs(out) - (-16.0)) < 1.5
    video_duration, audio_duration = _stream_durations(out)
    assert abs(audio_duration - video_duration) <= _AV_SYNC_TOLERANCE_SECONDS


@needs_ffmpeg
def test_render_leaves_a_digitally_silent_clip_silent(tmp_path: Path) -> None:
    silent = _video(tmp_path / "silent_stream.mp4", 2, silent_audio=True)
    out, _size, _sha, _args, meta = _render(tmp_path, [_clip(silent, 2.0)], "exp_quiet")
    assert meta["loudness"]["applied"] is False
    assert _max_volume(out, 0.0, 1.8) < _SILENT_DB
