"""How closely a video's opening frame matches the still it was conditioned on.

Image-to-video models do not hand the conditioning still back verbatim: on muse-video (2026-12-04,
Conan "Khe hở dưới cửa") frame 0 was the same picture zoomed in about 15% and redrawn, which put a
full-resolution SSIM at 0.47 and PSNR at 21 dB, no better than other frames of the same project.
Compared small (64x36 grey) after trying a few centre crops of the still, the true pair scored 0.62
and the twelve other first frames of that project scored at most 0.24. The score answers "does the
video start from this frame", not "did a face drift": a small redraw does not move it.
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

from .probe import MediaProcessingError

# Centre crops of the conditioning still tried against the video frame (1 = the whole still).
ZOOMS: tuple[float, ...] = (1.0, 1.05, 1.1, 1.15, 1.2)
COMPARE_SIZE = (64, 36)
_SSIM_ALL = re.compile(r"SSIM .*?All:([0-9.]+)")


def _ssim(reference: Path, frame: Path, zoom: float, *, ffmpeg_bin: str, timeout_seconds: float) -> float:
    width, height = COMPARE_SIZE
    crop = f"crop=iw/{zoom}:ih/{zoom}," if zoom != 1.0 else ""
    graph = (
        f"[0:v]scale={width}:{height}:flags=area,format=gray[frame];"
        f"[1:v]{crop}scale={width}:{height}:flags=area,format=gray[still];"
        "[frame][still]ssim"
    )
    # argv is passed directly to subprocess.run; no shell interpolation is involved.
    command = [
        ffmpeg_bin, "-hide_banner", "-nostdin",
        "-i", str(frame), "-i", str(reference),
        "-lavfi", graph, "-f", "null", "-",
    ]
    try:
        result = subprocess.run(command, capture_output=True, text=True, check=False, timeout=timeout_seconds)
    except FileNotFoundError as exc:
        raise MediaProcessingError("ffmpeg executable was not found.") from exc
    except subprocess.TimeoutExpired as exc:
        raise MediaProcessingError("ffmpeg timed out while comparing frames.") from exc
    match = _SSIM_ALL.search(result.stderr or "")
    if result.returncode != 0 or match is None:
        raise MediaProcessingError("Could not compare the frames.")
    return float(match.group(1))


def frame_similarity(
    reference_path: str | Path,
    frame_path: str | Path,
    *,
    ffmpeg_bin: str = "ffmpeg",
    timeout_seconds: float = 30.0,
) -> float:
    """Best grey SSIM (0..1) of ``frame_path`` against centre crops of ``reference_path``."""
    reference = Path(reference_path).expanduser().resolve()
    frame = Path(frame_path).expanduser().resolve()
    for path in (reference, frame):
        if not path.is_file() or path.stat().st_size == 0:
            raise MediaProcessingError("A frame to compare is missing or empty.")
    return max(
        _ssim(reference, frame, zoom, ffmpeg_bin=ffmpeg_bin, timeout_seconds=timeout_seconds)
        for zoom in ZOOMS
    )
