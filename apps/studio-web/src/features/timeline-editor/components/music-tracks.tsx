import {
  AlertTriangle,
  LoaderCircle,
  Music,
  Plus,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { InfoHint } from "@/components/shared/info-hint";
import { Button } from "@/components/ui/button";
import type { ProjectAsset } from "@/features/timeline-editor/api";
import {
  AUDIO_UPLOAD_ACCEPT,
  AUDIO_UPLOAD_MAX_BYTES,
  MAX_AUDIO_TRACKS,
  MAX_AUDIO_VOLUME,
  addMusicTrack,
  removeAudioTrack,
  updateAudioTrack,
  validateAudioTrack,
  type AudioTrackDraft,
  type AudioTrackPatch,
  type AudioUploadError,
} from "@/features/timeline-editor/audio-tracks";
import { formatTimecode } from "@/features/timeline-editor/timecode";
import { formatNumber } from "@/lib/i18n/formatters";
import { cn } from "@/lib/utils";

const FIELD =
  "h-8 w-full rounded-lg border border-input bg-secondary/40 px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-invalid:border-destructive";
const UPLOAD_MB = AUDIO_UPLOAD_MAX_BYTES / (1024 * 1024);

function parseNumber(raw: string): number {
  return raw.trim() === "" ? Number.NaN : Number(raw);
}

function sizeLabel(bytes: number): string {
  return `${formatNumber(Math.round((bytes / (1024 * 1024)) * 10) / 10)} MB`;
}

interface MusicTracksProps {
  tracks: readonly AudioTrackDraft[];
  onChange: (next: AudioTrackDraft[]) => void;
  /** The project's audio assets (newest first); undefined while loading or after an error. */
  assets: readonly ProjectAsset[] | undefined;
  assetsLoading: boolean;
  assetsError: string | null;
  onRetryAssets: () => void;
  /** Key of the track a file is being uploaded for, or null. */
  uploadingKey: string | null;
  /** Server error of the last upload, for the track it was meant for. */
  uploadError: { key: string; message: string } | null;
  /** Uploads a file the caller has already validated and attaches it to the track. */
  onUpload: (trackKey: string, file: File) => void;
  /** Checks a picked file; returns the normalized file or why it cannot be used. */
  prepareUpload: (file: File) => { file: File } | { error: AudioUploadError };
  /** Length of the sequence, title card included (fades are clamped to it by the exporter). */
  sequenceSeconds: number;
  disabled?: boolean;
}

/**
 * Music / voice-over tracks of the sequence: pick a project audio file or upload one, volume,
 * fades, mute and removal. Edits stay in the page's draft until saved or re-assembled.
 */
export function MusicTracks({
  tracks,
  onChange,
  assets,
  assetsLoading,
  assetsError,
  onRetryAssets,
  uploadingKey,
  uploadError,
  onUpload,
  prepareUpload,
  sequenceSeconds,
  disabled = false,
}: MusicTracksProps) {
  const { t } = useTranslation("timeline-editor");
  const idPrefix = useId();
  const fileInputs = useRef(new Map<string, HTMLInputElement | null>());
  const [pickError, setPickError] = useState<{ key: string; error: AudioUploadError } | null>(null);
  const patch = (key: string, value: AudioTrackPatch) =>
    onChange(updateAudioTrack(tracks, key, value));
  const assetById = new Map((assets ?? []).map((asset) => [asset.id, asset]));

  const pickFile = (key: string, file: File | undefined) => {
    if (!file) return;
    const prepared = prepareUpload(file);
    if ("error" in prepared) {
      setPickError({ key, error: prepared.error });
      return;
    }
    setPickError(null);
    onUpload(key, prepared.file);
  };

  return (
    <section aria-labelledby={`${idPrefix}-title`} className="space-y-3" data-testid="music-tracks">
      <h3 id={`${idPrefix}-title`} className="flex items-center gap-1.5 text-xs font-semibold">
        <Music className="size-3.5" aria-hidden="true" />
        {t("music.title")}
        <InfoHint label={t("music.hint")}>
          <p>{t("music.uploadHint", { mb: formatNumber(UPLOAD_MB) })}</p>
          <p>{t("music.loopNote")}</p>
          <p>{t("music.saveNote")}</p>
        </InfoHint>
      </h3>

      {assetsLoading && (
        <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
          {t("music.loadingFiles")}
        </p>
      )}
      {assetsError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <span>{assetsError}</span>
          <Button type="button" size="sm" variant="outline" onClick={onRetryAssets}>
            {t("music.retry")}
          </Button>
        </div>
      )}

      {tracks.length === 0 && <p className="text-xs text-muted-foreground">{t("music.empty")}</p>}

      <ol className="space-y-3">
        {tracks.map((track, index) => {
          const n = index + 1;
          const errors = validateAudioTrack(track);
          const fieldId = (name: string) => `${idPrefix}-${track.key}-${name}`;
          const uploading = uploadingKey === track.key;
          const missingAsset = !track.muted && !track.assetId;
          const unknownAsset =
            track.assetId !== null && assets !== undefined && !assetById.has(track.assetId);
          const pickErrorForTrack = pickError?.key === track.key ? pickError.error : null;
          return (
            <li
              key={track.key}
              data-testid="music-track"
              className={cn(
                "space-y-2 rounded-xl border border-border bg-secondary/30 p-3",
                track.muted && "opacity-70",
              )}
            >
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold">
                  {t("music.trackLabel", { n })}
                  <span className="ml-1 font-normal text-muted-foreground">
                    · {t(`music.type.${track.trackType}`)}
                  </span>
                </span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="ml-auto size-7"
                  aria-pressed={track.muted}
                  aria-label={t("music.mute")}
                  disabled={disabled}
                  onClick={() => patch(track.key, { muted: !track.muted })}
                >
                  {track.muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-7 text-destructive"
                  aria-label={t("music.remove", { n })}
                  disabled={disabled}
                  onClick={() => onChange(removeAudioTrack(tracks, track.key))}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="text-muted-foreground">{t("music.name")}</span>
                <input
                  value={track.name}
                  disabled={disabled}
                  onChange={(event) => patch(track.key, { name: event.target.value })}
                  className={FIELD}
                />
              </label>

              <div className="space-y-1 text-xs">
                <label htmlFor={fieldId("file")} className="text-muted-foreground">
                  {t("music.file")}
                </label>
                <div className="flex flex-wrap gap-2">
                  <select
                    id={fieldId("file")}
                    value={track.assetId ?? ""}
                    disabled={disabled || uploading}
                    onChange={(event) => {
                      const asset = assetById.get(event.target.value);
                      const renamed =
                        asset && (track.name === "BGM Track" || track.name.trim() === "")
                          ? { name: asset.filename }
                          : {};
                      patch(track.key, { assetId: asset?.id ?? null, ...renamed });
                    }}
                    className={cn(FIELD, "min-w-0 flex-1 basis-40")}
                  >
                    <option value="">{t("music.noFile")}</option>
                    {unknownAsset && <option value={track.assetId!}>{track.assetId}</option>}
                    {(assets ?? []).map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.filename} · {sizeLabel(asset.size_bytes)}
                      </option>
                    ))}
                  </select>
                  <input
                    ref={(element) => {
                      fileInputs.current.set(track.key, element);
                    }}
                    type="file"
                    accept={AUDIO_UPLOAD_ACCEPT}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                    data-testid="music-upload-input"
                    onChange={(event) => {
                      pickFile(track.key, event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    disabled={disabled || uploadingKey !== null}
                    onClick={() => fileInputs.current.get(track.key)?.click()}
                  >
                    {uploading ? (
                      <LoaderCircle className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Upload aria-hidden="true" />
                    )}
                    {uploading ? t("music.uploading") : t("music.upload")}
                  </Button>
                </div>
                {pickErrorForTrack && (
                  <p role="alert" className="text-destructive">
                    {pickErrorForTrack === "type"
                      ? t("music.uploadType")
                      : pickErrorForTrack === "size"
                        ? t("music.uploadSize", { mb: formatNumber(UPLOAD_MB) })
                        : t("music.uploadEmpty")}
                  </p>
                )}
                {uploadError?.key === track.key && !uploading && !pickErrorForTrack && (
                  <p role="alert" className="text-destructive">
                    {uploadError.message}
                  </p>
                )}
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex justify-between">
                  <label htmlFor={fieldId("volume")} className="text-muted-foreground">
                    {t("music.volume")}
                  </label>
                  <output htmlFor={fieldId("volume")} className="font-mono">
                    {t("music.volumeValue", {
                      percent: Number.isFinite(track.volume) ? Math.round(track.volume * 100) : "—",
                    })}
                  </output>
                </div>
                <input
                  id={fieldId("volume")}
                  type="range"
                  min={0}
                  max={MAX_AUDIO_VOLUME}
                  step={0.05}
                  value={Number.isFinite(track.volume) ? track.volume : 0}
                  disabled={disabled}
                  aria-invalid={errors.volume ? true : undefined}
                  onChange={(event) => patch(track.key, { volume: Number(event.target.value) })}
                  className="w-full accent-primary"
                />
                {track.volume > 1 && (
                  <p className="text-muted-foreground">{t("music.boostNote")}</p>
                )}
                {errors.volume && (
                  <p className="text-destructive">
                    {t(`music.validation.${errors.volume}`, { max: MAX_AUDIO_VOLUME })}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                {(["fadeIn", "fadeOut"] as const).map((field) => {
                  const value = field === "fadeIn" ? track.fadeInSeconds : track.fadeOutSeconds;
                  const error = errors[field];
                  return (
                    <label key={field} className="space-y-1 text-xs">
                      <span className="text-muted-foreground">{t(`music.${field}`)}</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        step={0.1}
                        min={0}
                        max={sequenceSeconds > 0 ? sequenceSeconds : undefined}
                        value={Number.isFinite(value) ? value : ""}
                        disabled={disabled}
                        aria-invalid={error ? true : undefined}
                        onChange={(event) =>
                          patch(
                            track.key,
                            field === "fadeIn"
                              ? { fadeInSeconds: parseNumber(event.target.value) }
                              : { fadeOutSeconds: parseNumber(event.target.value) },
                          )
                        }
                        className={FIELD}
                      />
                      {error && (
                        <span className="block text-destructive">
                          {t(`music.validation.${error}`, { max: MAX_AUDIO_VOLUME })}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
              {sequenceSeconds > 0 &&
                (track.fadeInSeconds > sequenceSeconds ||
                  track.fadeOutSeconds > sequenceSeconds) && (
                  <p className="text-xs text-muted-foreground">
                    {t("music.fadeHint", { max: formatTimecode(sequenceSeconds) })}
                  </p>
                )}

              {missingAsset && (
                <p
                  data-testid="music-track-without-asset"
                  className="flex items-start gap-1.5 text-xs text-warning"
                >
                  <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                  {t("music.withoutAsset")}
                </p>
              )}
              {track.muted && (
                <p className="text-xs text-muted-foreground">{t("music.mutedNote")}</p>
              )}
            </li>
          );
        })}
      </ol>

      <Button
        type="button"
        size="sm"
        variant="outline"
        className="w-full"
        disabled={disabled || tracks.length >= MAX_AUDIO_TRACKS}
        onClick={() => onChange(addMusicTrack(tracks))}
      >
        <Plus aria-hidden="true" />
        {t("music.add")}
      </Button>
      {tracks.length >= MAX_AUDIO_TRACKS && (
        <p className="text-xs text-muted-foreground">
          {t("music.limit", { max: MAX_AUDIO_TRACKS })}
        </p>
      )}
      {/* Legal responsibility stays visible; the rest is behind the ⓘ in the heading. */}
      <p className="text-xs text-foreground">{t("music.licenseNote")}</p>
    </section>
  );
}
