"""Fingerprints of media already handed to a client.

muse.ai's agent sometimes answers a repeated request with the file it made for an earlier one: on
2026-12-05 two identical video requests ten minutes apart came back byte-identical. The browser driver
checks each result against this index and asks for a fresh file once before failing, so a client never
stores the same clip as a new take.
"""

from __future__ import annotations

import json
import logging
import threading
from pathlib import Path

log = logging.getLogger(__name__)


class DeliveredMedia:
    """SHA-256 digests of delivered media, newest last, kept on disk (bounded)."""

    def __init__(self, path: Path, limit: int = 5000) -> None:
        self._path = path
        self._limit = limit
        self._lock = threading.Lock()
        self._digests: list[str] = []
        try:
            data = json.loads(path.read_text())
            if isinstance(data, list):
                self._digests = [d for d in data if isinstance(d, str)][-limit:]
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as exc:
            log.warning("delivered-media index unreadable, starting empty: %s", exc)
        self._known = set(self._digests)

    def seen(self, digest: str) -> bool:
        return digest in self._known

    def add(self, digest: str) -> None:
        with self._lock:
            if digest in self._known:
                return
            self._digests.append(digest)
            self._known.add(digest)
            if len(self._digests) > self._limit:
                dropped = self._digests[: len(self._digests) - self._limit]
                self._digests = self._digests[-self._limit:]
                self._known.difference_update(dropped)
            try:
                self._path.parent.mkdir(parents=True, exist_ok=True)
                tmp = self._path.with_suffix(".tmp")
                tmp.write_text(json.dumps(self._digests))
                tmp.replace(self._path)
            except OSError as exc:  # the in-memory index still protects this run
                log.warning("could not save the delivered-media index: %s", exc)
