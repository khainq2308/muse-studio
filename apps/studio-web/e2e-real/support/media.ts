import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";

export function sha256File(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface ProbeSummary {
  hasVideo: boolean;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  codec: string | null;
  formatName: string | null;
}

interface FfprobeJson {
  streams?: {
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    r_frame_rate?: string;
  }[];
  format?: { duration?: string; format_name?: string };
}

/** ffprobe (argv list, no shell, timeout) of a media file; throws when it cannot be decoded. */
export function ffprobeSummary(file: string): ProbeSummary {
  const result = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-of",
      "json",
      "-show_entries",
      "format=format_name,duration:stream=codec_type,codec_name,width,height,r_frame_rate",
      file,
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (result.status !== 0) {
    throw new Error(`ffprobe failed: ${(result.stderr ?? "").slice(-300)}`);
  }
  const data = JSON.parse(result.stdout || "{}") as FfprobeJson;
  const video = (data.streams ?? []).find((stream) => stream.codec_type === "video");
  const [num, den] = (video?.r_frame_rate ?? "0/1").split("/").map(Number);
  const duration = data.format?.duration;
  return {
    hasVideo: video !== undefined,
    durationSeconds: duration && duration !== "N/A" ? Number(duration) : null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps: den ? Number((num / den).toFixed(3)) : null,
    codec: video?.codec_name ?? null,
    formatName: data.format?.format_name ?? null,
  };
}

/** Writes a stereo sine WAV with FFmpeg lavfi (argv list, no shell, timeout); no binary fixtures. */
export function generateSineWav(file: string, seconds: number, frequency = 440): void {
  const result = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${frequency}:duration=${seconds}`,
      "-ac",
      "2",
      file,
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (result.status !== 0) {
    throw new Error(`ffmpeg could not generate the WAV: ${(result.stderr ?? "").slice(-300)}`);
  }
}

export interface AudioFacts {
  hasAudio: boolean;
  codec: string | null;
  durationSeconds: number | null;
}

/** The first audio stream of a media file (ffprobe, argv list, timeout). */
export function audioStreamFacts(file: string): AudioFacts {
  const result = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "a:0",
      "-of",
      "json",
      "-show_entries",
      "stream=codec_name,duration",
      file,
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (result.status !== 0) throw new Error(`ffprobe failed: ${(result.stderr ?? "").slice(-300)}`);
  const stream = (
    JSON.parse(result.stdout || "{}") as { streams?: { codec_name?: string; duration?: string }[] }
  ).streams?.[0];
  return {
    hasAudio: stream !== undefined,
    codec: stream?.codec_name ?? null,
    durationSeconds: stream?.duration && stream.duration !== "N/A" ? Number(stream.duration) : null,
  };
}

/** Peak level (dB) of the first audio stream via FFmpeg volumedetect; -Infinity for silence. */
export function maxVolumeDb(file: string): number {
  const result = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostdin",
      "-i",
      file,
      "-map",
      "0:a:0",
      "-af",
      "volumedetect",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (result.status !== 0)
    throw new Error(`volumedetect failed: ${(result.stderr ?? "").slice(-300)}`);
  const match = /max_volume:\s*(-?(?:\d+(?:\.\d+)?|inf)) dB/.exec(result.stderr ?? "");
  if (!match) throw new Error("volumedetect reported no max_volume");
  return match[1] === "-inf" ? Number.NEGATIVE_INFINITY : Number(match[1]);
}
