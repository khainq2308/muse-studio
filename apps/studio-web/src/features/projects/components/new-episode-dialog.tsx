import { useNavigate } from "@tanstack/react-router";
import {
  Clapperboard,
  Film,
  Fingerprint,
  ImageIcon,
  LoaderCircle,
  MapPin,
  ScrollText,
  Settings2,
  type LucideIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDuplicateProject } from "@/entities/project/api";
import { actionErrorMessage } from "@/lib/api/errors";
import { nextEpisodeName } from "@/features/projects/episode";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

interface NewEpisodeDialogProps {
  projectId: string;
  projectName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Start the next episode of a series: a new project that keeps the Story Bible. */
export function NewEpisodeDialog({
  projectId,
  projectName,
  open,
  onOpenChange,
}: NewEpisodeDialogProps) {
  const { t } = useTranslation("projects");
  const navigate = useNavigate();
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const duplicateMutation = useDuplicateProject();
  const nameId = useId();
  const [name, setName] = useState(() =>
    nextEpisodeName(projectName, t("settings.newEpisode.episodeWord")),
  );

  const kept: Array<{ icon: LucideIcon; label: string }> = [
    { icon: Fingerprint, label: t("settings.newEpisode.keptCharacters") },
    { icon: MapPin, label: t("settings.newEpisode.keptPlaces") },
    { icon: ImageIcon, label: t("settings.newEpisode.keptReferences") },
    { icon: Settings2, label: t("settings.newEpisode.keptSettings") },
  ];
  const fresh: Array<{ icon: LucideIcon; label: string }> = [
    { icon: ScrollText, label: t("settings.newEpisode.freshScript") },
    { icon: Film, label: t("settings.newEpisode.freshShots") },
  ];

  const create = () => {
    if (!name.trim() || duplicateMutation.isPending) return;
    duplicateMutation.mutate(
      projectId,
      {
        onSuccess: (episode) => {
          onOpenChange(false);
          void navigate({
            to: "/projects/$projectId/$module",
            params: { projectId: episode.id, module: "script-studio" },
            search: { view: "import" },
          });
        },
      },
      { storyBibleOnly: true, name: name.trim() },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !duplicateMutation.isPending && onOpenChange(next)}>
      <DialogContent data-testid="new-episode-dialog" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Clapperboard className="size-4" aria-hidden="true" />
            {t("settings.newEpisode.title")}
          </DialogTitle>
          <DialogDescription>{t("settings.newEpisode.description")}</DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
        >
          <div className="space-y-1.5">
            <label htmlFor={nameId} className="text-xs font-medium text-muted-foreground">
              {t("settings.newEpisode.nameLabel")}
            </label>
            <input
              id={nameId}
              type="text"
              value={name}
              maxLength={255}
              required
              disabled={duplicateMutation.isPending}
              onChange={(event) => setName(event.target.value)}
              className={cn(
                "block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm",
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                "disabled:cursor-not-allowed disabled:opacity-60",
              )}
            />
          </div>

          <div className="grid overflow-hidden rounded-xl border border-[var(--glass-border)] sm:grid-cols-2">
            {(
              [
                ["kept", t("settings.newEpisode.keptTitle"), kept],
                ["fresh", t("settings.newEpisode.freshTitle"), fresh],
              ] as const
            ).map(([key, title, items]) => (
              <section
                key={key}
                aria-label={title}
                className={cn(
                  "space-y-2 p-3",
                  key === "kept"
                    ? "bg-foreground/[0.035]"
                    : "border-t border-[var(--glass-border)] sm:border-t-0 sm:border-l",
                )}
              >
                <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
                <ul className="space-y-1.5">
                  {items.map(({ icon: Icon, label }) => (
                    <li key={label} className="flex items-center gap-2 text-sm">
                      <Icon
                        className={cn(
                          "size-3.5 shrink-0",
                          key === "kept" ? "text-foreground" : "text-muted-foreground",
                        )}
                        aria-hidden="true"
                      />
                      {label}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          {duplicateMutation.isError && (
            <p role="alert" className="text-xs text-destructive">
              {actionErrorMessage(
                duplicateMutation.error,
                activeAdminToken,
                t("settings.newEpisode.action"),
              )}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={duplicateMutation.isPending}
              onClick={() => onOpenChange(false)}
            >
              {t("settings.newEpisode.cancel")}
            </Button>
            <Button type="submit" disabled={duplicateMutation.isPending || !name.trim()}>
              {duplicateMutation.isPending ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Clapperboard className="size-4" aria-hidden="true" />
              )}
              {duplicateMutation.isPending
                ? t("settings.newEpisode.creating")
                : t("settings.newEpisode.create")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
