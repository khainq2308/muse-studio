import { useCallback, useEffect, useState } from "react";

export interface VideoClock {
  playing: boolean;
  /** Playhead and length in seconds (0 until the metadata loads). */
  current: number;
  duration: number;
  toggle: () => void;
  seek: (seconds: number) => void;
}

/**
 * Play state and playhead of a `<video>` driven by the app's own transport (no native
 * controls), following the element's media events.
 */
export function useVideoClock(video: HTMLVideoElement | null | undefined): VideoClock {
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    if (!video) {
      setPlaying(false);
      setCurrent(0);
      setDuration(0);
      return;
    }
    const sync = () => {
      setPlaying(!video.paused && !video.ended);
      setCurrent(video.currentTime || 0);
      setDuration(Number.isFinite(video.duration) ? video.duration : 0);
    };
    sync();
    const events = [
      "play",
      "pause",
      "ended",
      "timeupdate",
      "loadedmetadata",
      "durationchange",
      "seeked",
    ];
    for (const name of events) video.addEventListener(name, sync);
    return () => {
      for (const name of events) video.removeEventListener(name, sync);
    };
  }, [video]);

  const toggle = useCallback(() => {
    if (!video) return;
    if (video.paused || video.ended) void video.play().catch(() => undefined);
    else video.pause();
  }, [video]);

  const seek = useCallback(
    (seconds: number) => {
      if (!video) return;
      video.currentTime = seconds;
      setCurrent(seconds);
    },
    [video],
  );

  return { playing, current, duration, toggle, seek };
}
