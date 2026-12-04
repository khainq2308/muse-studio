from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from muse_media.frame_similarity import ZOOMS, frame_similarity
from muse_media.probe import MediaProcessingError


def _frames(tmp_path: Path) -> tuple[Path, Path]:
    still, frame = tmp_path / "still.png", tmp_path / "frame.png"
    still.write_bytes(b"\x89PNG\r\n\x1a\nstill")
    frame.write_bytes(b"\x89PNG\r\n\x1a\nframe")
    return still, frame


def test_returns_the_best_score_over_the_centre_crops(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    still, frame = _frames(tmp_path)
    scores = iter([0.30, 0.41, 0.58, 0.62, 0.55])
    commands: list[list[str]] = []

    def fake_run(command, **kwargs):
        commands.append(command)
        assert kwargs["check"] is False and kwargs["timeout"] == 30.0
        stderr = f"[Parsed_ssim_4 @ 0x0] SSIM Y:0.5 (3.0) All:{next(scores)} (4.2)\n"
        return subprocess.CompletedProcess(command, 0, "", stderr)

    monkeypatch.setattr(subprocess, "run", fake_run)
    assert frame_similarity(still, frame) == 0.62
    assert len(commands) == len(ZOOMS)
    # The video frame is input 0, the still input 1; only the still is cropped, never via a shell.
    assert commands[0][commands[0].index("-i") + 1] == str(frame.resolve())
    assert "crop=" not in commands[0][commands[0].index("-lavfi") + 1]
    assert "[1:v]crop=iw/1.15:ih/1.15," in commands[3][commands[3].index("-lavfi") + 1]


def test_refuses_missing_frames_and_unreadable_ffmpeg_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    still, frame = _frames(tmp_path)
    with pytest.raises(MediaProcessingError, match="missing or empty"):
        frame_similarity(still, tmp_path / "nope.png")

    monkeypatch.setattr(
        subprocess, "run", lambda command, **kwargs: subprocess.CompletedProcess(command, 1, "", "Invalid data")
    )
    with pytest.raises(MediaProcessingError, match="Could not compare"):
        frame_similarity(still, frame)

    def missing(command, **kwargs):
        raise FileNotFoundError

    monkeypatch.setattr(subprocess, "run", missing)
    with pytest.raises(MediaProcessingError, match="not found"):
        frame_similarity(still, frame)
