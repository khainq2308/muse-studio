from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

from muse_media.probe import MediaProcessingError, probe_audio


def _response(streams: list[dict], duration: str | None = "2.0") -> str:
    payload: dict = {"streams": streams}
    if duration is not None:
        payload["format"] = {"duration": duration}
    return json.dumps(payload)


AUDIO_STREAM = {
    "codec_type": "audio",
    "codec_name": "mp3",
    "channels": 2,
    "sample_rate": "44100",
    "duration": "2.0",
}


@pytest.fixture
def source(tmp_path: Path) -> Path:
    path = tmp_path / "input.mp3"
    path.write_bytes(b"placeholder")
    return path


def test_probe_audio_returns_first_audio_stream(source: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[list[str], dict]] = []

    def fake_run(command, **kwargs):
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(
            command, 0, _response([{"codec_type": "video", "codec_name": "mjpeg"}, AUDIO_STREAM]), ""
        )

    monkeypatch.setattr(subprocess, "run", fake_run)
    result = probe_audio(source, timeout_seconds=7.0)

    command, kwargs = calls[0]
    assert command[0] == "ffprobe"
    assert command[-1] == str(source.resolve())
    assert kwargs["timeout"] == 7.0
    assert kwargs["check"] is False
    assert "shell" not in kwargs
    assert result.codec_name == "mp3"
    assert result.duration_seconds == 2.0
    assert result.channels == 2
    assert result.sample_rate == 44100
    assert result.audio_stream_count == 1


def test_probe_audio_falls_back_to_stream_duration(source: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda command, **kwargs: subprocess.CompletedProcess(
            command, 0, _response([AUDIO_STREAM], duration=None), ""
        ),
    )
    assert probe_audio(source).duration_seconds == 2.0


def test_probe_audio_rejects_a_file_without_audio(source: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda command, **kwargs: subprocess.CompletedProcess(
            command, 0, _response([{"codec_type": "video", "codec_name": "h264"}]), ""
        ),
    )
    with pytest.raises(MediaProcessingError, match="no audio stream"):
        probe_audio(source)


@pytest.mark.parametrize("duration", ["N/A", "0", "-1", "nan", "inf"])
def test_probe_audio_rejects_unknown_or_invalid_duration(
    source: Path, monkeypatch: pytest.MonkeyPatch, duration: str
) -> None:
    stream = {**AUDIO_STREAM, "duration": duration}
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda command, **kwargs: subprocess.CompletedProcess(
            command, 0, _response([stream], duration=duration), ""
        ),
    )
    with pytest.raises(MediaProcessingError, match="duration"):
        probe_audio(source)


def test_probe_audio_nonzero_exit_does_not_leak_stderr(source: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda command, **kwargs: subprocess.CompletedProcess(command, 1, "", "secret=abc123 moov atom not found"),
    )
    with pytest.raises(MediaProcessingError) as excinfo:
        probe_audio(source)
    assert "abc123" not in str(excinfo.value)


def test_probe_audio_timeout_is_reported(source: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_run(command, **kwargs):
        raise subprocess.TimeoutExpired(command, kwargs["timeout"])

    monkeypatch.setattr(subprocess, "run", fake_run)
    with pytest.raises(MediaProcessingError, match="timed out"):
        probe_audio(source, timeout_seconds=0.5)


def test_probe_audio_rejects_missing_file(tmp_path: Path) -> None:
    with pytest.raises(MediaProcessingError, match="does not exist"):
        probe_audio(tmp_path / "missing.mp3")


def test_probe_audio_rejects_invalid_json(source: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        subprocess, "run", lambda command, **kwargs: subprocess.CompletedProcess(command, 0, "{not json", "")
    )
    with pytest.raises(MediaProcessingError, match="invalid JSON"):
        probe_audio(source)
