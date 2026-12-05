"""Seam check: does a take start from the still it was conditioned on?

An image-to-video take should open on its conditioning still (the shot's first frame, or the previous
shot's last frame in a frame chain). ``muse_media.frame_similarity`` scores the take's frame 0 against
that still. The bands were set on a real conditioned take of 2026-12-04 (0.62) against twelve other first
frames of its project (0.05-0.24), and held on six more real takes on 2026-12-05, each checked by eye:
chained 0.996/0.997, started from a drawn first frame 0.585/0.541, redrawn by muse.ai 0.189/0.149
(docs/evidence/muse2api/2026-12-05-ve-tau-real-flow.md). The score catches a take that did not start from
the frame (the gateway or model ignored it, or the picture was re-imagined); it does not see a face
drifting within an otherwise matching frame.
"""
from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from typing import Literal

from muse_media.frame_similarity import frame_similarity
from muse_media.probe import MediaProcessingError

from muse_orchestrator.services.asset_storage import AssetStorageError, LocalAssetStorage

logger = logging.getLogger(__name__)

# At or above: the take starts from the conditioning still.
SEAM_MATCH = 0.45
# Below: it most likely does not; between the two, a person should look.
SEAM_DRIFT = 0.30

SeamVerdict = Literal["match", "review", "drift"]


def seam_verdict(similarity: float | None) -> SeamVerdict | None:
    """The band of a stored score (None when the take was not measured)."""
    if similarity is None:
        return None
    if similarity >= SEAM_MATCH:
        return "match"
    if similarity < SEAM_DRIFT:
        return "drift"
    return "review"


def stored_path(media_root: str | Path, storage_rel_path: str) -> Path | None:
    """An asset's file under MEDIA_ROOT, or None when the stored path is unsafe."""
    try:
        return LocalAssetStorage(media_root).resolve_safe_path(storage_rel_path)
    except AssetStorageError:
        return None


async def measure_seam(still_path: Path | None, frame_path: Path | str | None) -> float | None:
    """Score a take's frame 0 against its conditioning still.

    Never raises: a seam that cannot be measured (missing file, FFmpeg failure) is reported as None,
    so it can never fail or block the take.
    """
    if still_path is None or frame_path is None:
        return None
    try:
        return round(await asyncio.to_thread(frame_similarity, still_path, frame_path), 3)
    except (MediaProcessingError, OSError) as exc:
        logger.warning("Seam check skipped (%s)", type(exc).__name__)
        return None
