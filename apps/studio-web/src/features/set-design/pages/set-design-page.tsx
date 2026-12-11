import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Check, Circle, LoaderCircle, MapPin, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageGenerationControl } from "@/components/shared/image-generation-control";
import { LeaveGuardDialog } from "@/components/shared/leave-guard-dialog";
import { useLeaveGuard } from "@/components/shared/use-leave-guard";
import { Button } from "@/components/ui/button";
import { useConnections } from "@/entities/connection/api";
import { DEFAULT_IMAGE_MODEL, withDirectorNote } from "@/entities/reference-image/state";
import { useProjectShots } from "@/entities/shot/api";
import { useStoryBible } from "@/entities/story-bible/api";
import {
  useAddSetCamera,
  useDeleteSetCamera,
  useSaveSetWalls,
  useSetDesign,
  useSetImageJobs,
  useStartSetCameraView,
  useStartSetFloorPlan,
  useUpdateSetCamera,
} from "@/features/set-design/api";
import { CameraInspector } from "@/features/set-design/components/camera-inspector";
import { FloorPlanCanvas } from "@/features/set-design/components/floor-plan-canvas";
import { SetNavigator } from "@/features/set-design/components/set-navigator";
import { ViewStrip } from "@/features/set-design/components/view-strip";
import { WallsEditor } from "@/features/set-design/components/walls-editor";
import {
  turn,
  wallsDraft,
  wallsEqual,
  wallsRequest,
  type Facing,
  type SetCameraOut,
  type SetCameraUpdateIn,
  type SetDesignOut,
} from "@/features/set-design/set-utils";
import { actionErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

type InspectorTab = "walls" | "camera";

interface SetDesignPageProps {
  projectId: string;
}

/**
 * The set design stage (P3 of docs/research/2026-12-11-set-design-workflow.md): a location's
 * layout wall by wall, its floor plan, the cameras placed on it and their views of the empty set.
 * A shot taken from a camera then draws its first frame from that camera's approved view.
 */
export default function SetDesignPage({ projectId }: SetDesignPageProps) {
  const { t } = useTranslation("set-design");
  const navigate = useNavigate();
  // One primitive per selector: a selector that returns a new object re-renders forever.
  const searchSet = useSearch({ strict: false, select: (s) => s.set });
  const searchCam = useSearch({ strict: false, select: (s) => s.cam });
  const storyBible = useStoryBible(projectId);
  const shots = useProjectShots(projectId);

  const locations = useMemo(
    () => (storyBible.data ?? []).filter((entry) => entry.entry_type === "location"),
    [storyBible.data],
  );
  const location = locations.find((l) => l.code_name === searchSet) ?? locations[0];
  const codeName = location?.code_name ?? "";

  // Unsaved layout of the open location: switching location asks first (the route guard only
  // covers leaving the stage, not a change of `?set=`).
  const [layoutDirty, setLayoutDirty] = useState(false);
  const [pendingSet, setPendingSet] = useState<string | null>(null);

  const select = useCallback(
    (next: { set?: string; cam?: string }) =>
      void navigate({
        to: "/projects/$projectId/$module",
        params: { projectId, module: "set-design" },
        search: (prev) => ({ ...prev, set: next.set ?? prev.set, cam: next.cam }),
        replace: true,
      }),
    [navigate, projectId],
  );
  const chooseSet = (code: string) => {
    if (code === codeName) return;
    if (layoutDirty) setPendingSet(code);
    else select({ set: code, cam: undefined });
  };

  if (storyBible.isPending) {
    return (
      <div role="status" className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        {t("loading")}
      </div>
    );
  }
  if (storyBible.isError) {
    return (
      <div role="alert" className="flex items-center gap-3 p-6 text-sm text-destructive">
        <TriangleAlert className="size-4" aria-hidden="true" />
        {t("errors.bible")}
        <Button variant="outline" size="sm" onClick={() => void storyBible.refetch()}>
          {t("errors.retry")}
        </Button>
      </div>
    );
  }
  if (!location) {
    return (
      <div
        data-testid="set-design-empty"
        className="glass mx-auto mt-10 flex max-w-lg flex-col items-center gap-3 rounded-2xl p-8 text-center"
      >
        <MapPin className="size-6 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-base font-semibold">{t("empty.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("empty.body")}</p>
        <Button asChild size="sm" variant="outline">
          <Link
            to="/projects/$projectId/$module"
            params={{ projectId, module: "script-studio" }}
            search={{ view: "script" }}
          >
            {t("empty.action")}
          </Link>
        </Button>
      </div>
    );
  }

  return (
    <div
      data-testid="set-design-page"
      className="flex w-full flex-col gap-2.5 lg:h-[calc(100dvh-var(--app-chrome-h))] lg:overflow-hidden"
    >
      {/* On narrow screens the navigator gives way to a select. */}
      <label className="glass flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-xs md:hidden">
        <span className="font-medium">{t("nav.title")}</span>
        <select
          className="min-w-0 flex-1 rounded-lg border border-input bg-background px-2 py-1 text-sm"
          value={codeName}
          onChange={(event) => chooseSet(event.target.value)}
        >
          {locations.map((l) => (
            <option key={l.code_name} value={l.code_name}>
              {l.display_name}
            </option>
          ))}
        </select>
      </label>
      <div className="flex min-h-0 flex-1 rounded-2xl border border-border bg-card shadow-2xl lg:overflow-hidden">
        <SetNavigator
          locations={locations}
          shots={shots.data ?? []}
          selectedCode={codeName}
          onSelect={chooseSet}
          className="hidden h-full w-60 shrink-0 md:flex"
        />
        <LocationSet
          key={codeName}
          projectId={projectId}
          codeName={codeName}
          entryId={location.id}
          lightingRule={String(
            (location.mutable_attributes as Record<string, unknown> | null)?.lighting_rule ?? "",
          )}
          cameraId={searchCam}
          onSelectCamera={(cam) => select({ cam })}
          onDirtyChange={setLayoutDirty}
        />
      </div>
      <LeaveGuardDialog
        open={pendingSet !== null}
        title={t("leave.title")}
        description={t("leave.body")}
        confirmLabel={t("leave.confirm")}
        onStay={() => setPendingSet(null)}
        onLeave={() => {
          const next = pendingSet;
          setPendingSet(null);
          setLayoutDirty(false);
          if (next) select({ set: next, cam: undefined });
        }}
      />
    </div>
  );
}

function LocationSet({
  projectId,
  codeName,
  entryId,
  lightingRule,
  cameraId,
  onSelectCamera,
  onDirtyChange,
}: {
  projectId: string;
  codeName: string;
  entryId: string;
  lightingRule: string;
  cameraId?: string;
  onSelectCamera: (cameraId: string | undefined) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { t } = useTranslation("set-design");
  const query = useSetDesign(projectId, codeName);

  if (query.isPending) {
    return (
      <div
        role="status"
        className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        {t("loading")}
      </div>
    );
  }
  if (query.isError) {
    return (
      <div
        role="alert"
        className="flex flex-1 items-center justify-center gap-3 text-sm text-destructive"
      >
        <TriangleAlert className="size-4" aria-hidden="true" />
        {t("errors.set", { message: query.error.message })}
        <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
          {t("errors.retry")}
        </Button>
      </div>
    );
  }
  return (
    <SetWorkspace
      projectId={projectId}
      design={query.data}
      entryId={entryId}
      lightingRule={lightingRule}
      cameraId={cameraId}
      onSelectCamera={onSelectCamera}
      onDirtyChange={onDirtyChange}
    />
  );
}

function SetWorkspace({
  projectId,
  design,
  entryId,
  lightingRule,
  cameraId,
  onSelectCamera,
  onDirtyChange,
}: {
  projectId: string;
  design: SetDesignOut;
  entryId: string;
  lightingRule: string;
  cameraId?: string;
  onSelectCamera: (cameraId: string | undefined) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { t } = useTranslation("set-design");
  const adminToken = useSessionStore((state) => state.adminToken);
  const codeName = design.location_code;
  const connections = useConnections();
  const imageConnections = useMemo(
    () =>
      connections.data
        ?.filter((c) => c.provider_type === "muse2api" && c.enabled)
        .map((c) => ({ id: c.id, name: c.name })),
    [connections.data],
  );

  const saveWalls = useSaveSetWalls(projectId, codeName);
  const addCamera = useAddSetCamera(projectId, codeName);
  const updateCamera = useUpdateSetCamera(projectId, codeName);
  const deleteCamera = useDeleteSetCamera(projectId, codeName);
  const startPlan = useStartSetFloorPlan(projectId, codeName);
  const startView = useStartSetCameraView(projectId, codeName);
  const jobs = useSetImageJobs(
    projectId,
    codeName,
    entryId,
    design.cameras.map((c) => c.id),
  );

  const saved = useMemo(() => wallsDraft(design.walls), [design.walls]);
  const [draft, setDraft] = useState(saved);
  const dirty = !wallsEqual(draft, saved);
  const guard = useLeaveGuard({ dirty });
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  const [tab, setTab] = useState<InspectorTab>(cameraId ? "camera" : "walls");

  const camera = design.cameras.find((c) => c.id === cameraId);
  // The camera tab shows only with a camera; otherwise the layout tab is the open one.
  const openTab: InspectorTab = tab === "camera" && camera ? "camera" : "walls";
  useEffect(() => {
    if (cameraId && !camera) onSelectCamera(undefined);
  }, [camera, cameraId, onSelectCamera]);

  const chooseCamera = (id: string | undefined) => {
    onSelectCamera(id);
    if (id) setTab("camera");
  };

  const approvedViews = design.cameras.filter((c) => c.view_approved).length;
  const hasWalls = Object.keys(design.walls).length > 0;
  const steps = [
    { key: "walls", done: hasWalls },
    { key: "plan", done: Boolean(design.floor_plan_asset_id) },
    { key: "cameras", done: design.cameras.length > 0 },
    { key: "views", done: design.cameras.length > 0 && approvedViews === design.cameras.length },
  ] as const;

  const errorOf = (error: unknown, action: string) =>
    error ? actionErrorMessage(error, adminToken, action) : null;

  const turnCamera = (target: SetCameraOut, delta: number) =>
    updateCamera.mutate({ cameraId: target.id, body: { facing: turn(target.facing, delta) } });

  const planJob =
    jobs.planJob ?? (startPlan.data?.target_id === entryId ? startPlan.data : undefined);
  const viewJob = camera
    ? (jobs.viewJobs.get(camera.id) ??
      (startView.data?.target_id === camera.id ? startView.data : undefined))
    : undefined;

  const planControl = (
    <ImageGenerationControl
      projectId={projectId}
      buttonLabel={design.floor_plan_asset_id ? t("plan.regenerate") : t("plan.generate")}
      confirmTitle={t("plan.confirmTitle", { name: design.display_name })}
      summary={t("plan.summary", { name: design.display_name })}
      connections={connections.isError ? [] : imageConnections}
      defaultModel={DEFAULT_IMAGE_MODEL}
      disabledReason={hasWalls ? (dirty ? t("plan.saveFirst") : null) : t("plan.needsWalls")}
      isStarting={startPlan.isPending}
      startError={errorOf(startPlan.error, t("plan.action"))}
      job={planJob}
      failureNote={design.floor_plan_asset_id ? t("plan.keptNote") : null}
      onStart={(connectionId, modelId) =>
        startPlan.mutate({ connection_id: connectionId, model_id: modelId })
      }
      onRetry={(failed, note) =>
        startPlan.mutate({
          connection_id: failed.connection_id,
          model_id: failed.model_id,
          prompt: note ? withDirectorNote(failed.prompt, note) : null,
        })
      }
    />
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col lg:flex-row lg:overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col lg:min-h-0">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">{design.display_name}</h2>
            {lightingRule && (
              <p className="truncate text-xs text-muted-foreground" title={lightingRule}>
                {t("header.lighting", { rule: lightingRule })}
              </p>
            )}
          </div>
          <ol aria-label={t("header.steps")} className="flex flex-wrap items-center gap-1.5">
            {steps.map((step) => (
              <li
                key={step.key}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
                  step.done
                    ? "border-success/30 bg-success/10 text-success"
                    : "border-border text-muted-foreground",
                )}
              >
                {step.done ? (
                  <Check className="size-3" aria-hidden="true" />
                ) : (
                  <Circle className="size-3" aria-hidden="true" />
                )}
                {t(`header.step.${step.key}`, {
                  approved: approvedViews,
                  total: design.cameras.length,
                })}
              </li>
            ))}
          </ol>
        </header>

        <FloorPlanCanvas
          design={design}
          selectedCameraId={camera?.id}
          onSelectCamera={chooseCamera}
          adding={addCamera.isPending}
          onAddCamera={(x, y, facing: Facing) =>
            addCamera.mutate(
              { x, y, facing, height: "eye_level", lens: "normal", position: "" },
              { onSuccess: (created) => chooseCamera(created.id) },
            )
          }
          onMoveCamera={(id, x, y) => updateCamera.mutate({ cameraId: id, body: { x, y } })}
          onSetFacing={(id, facing) => updateCamera.mutate({ cameraId: id, body: { facing } })}
          planControl={planControl}
          className="lg:min-h-0 lg:flex-1"
        />
        {addCamera.error && (
          <p role="alert" className="px-3 py-1 text-xs text-destructive">
            {errorOf(addCamera.error, t("camera.addAction"))}
          </p>
        )}
        <ViewStrip
          cameras={design.cameras}
          viewJobs={jobs.viewJobs}
          selectedCameraId={camera?.id}
          onSelect={chooseCamera}
          className="shrink-0 border-t border-border"
        />
      </div>

      <aside
        aria-label={t("inspector.label")}
        className="flex w-full shrink-0 flex-col border-t border-border bg-card lg:h-full lg:w-96 lg:border-t-0 lg:border-l"
      >
        <div className="shrink-0 border-b border-border bg-muted/25 p-2.5">
          <div
            role="tablist"
            aria-label={t("inspector.label")}
            className="inline-flex w-full gap-0.5 rounded-xl border border-border bg-secondary/80 p-1"
          >
            {(["walls", "camera"] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={openTab === id}
                disabled={id === "camera" && !camera}
                data-testid={`set-tab-${id}`}
                onClick={() => setTab(id)}
                className={cn(
                  "flex flex-1 items-center justify-center rounded-lg py-1.5 text-xs transition-all disabled:opacity-50",
                  openTab === id
                    ? "border border-border/60 bg-card font-semibold text-foreground shadow-2xs"
                    : "font-medium text-muted-foreground hover:text-foreground",
                )}
              >
                {id === "walls"
                  ? t("inspector.walls")
                  : camera
                    ? t("inspector.camera", { label: camera.label })
                    : t("inspector.noCamera")}
              </button>
            ))}
          </div>
        </div>
        <div role="tabpanel" className="lg:min-h-0 lg:flex-1">
          {openTab === "camera" && camera ? (
            <CameraInspector
              key={camera.id}
              camera={camera}
              hasPlan={Boolean(design.floor_plan_asset_id)}
              busy={updateCamera.isPending && updateCamera.variables?.cameraId === camera.id}
              error={
                updateCamera.variables?.cameraId === camera.id
                  ? errorOf(updateCamera.error, t("camera.updateAction"))
                  : null
              }
              onUpdate={(body: SetCameraUpdateIn) =>
                updateCamera.mutate({ cameraId: camera.id, body })
              }
              onTurn={(delta) => turnCamera(camera, delta)}
              deleting={deleteCamera.isPending}
              deleteError={errorOf(deleteCamera.error, t("camera.deleteAction"))}
              onDelete={() =>
                deleteCamera.mutate(camera.id, { onSuccess: () => onSelectCamera(undefined) })
              }
              viewControl={
                <ImageGenerationControl
                  projectId={projectId}
                  buttonLabel={camera.view_asset_id ? t("view.regenerate") : t("view.generate")}
                  confirmTitle={t("view.confirmTitle", { label: camera.label })}
                  summary={t("view.summary", { label: camera.label, name: design.display_name })}
                  connections={connections.isError ? [] : imageConnections}
                  defaultModel={DEFAULT_IMAGE_MODEL}
                  disabledReason={design.floor_plan_asset_id ? null : t("view.needsPlan")}
                  isStarting={startView.isPending && startView.variables?.cameraId === camera.id}
                  startError={
                    startView.variables?.cameraId === camera.id
                      ? errorOf(startView.error, t("view.action"))
                      : null
                  }
                  job={viewJob}
                  failureNote={camera.view_asset_id ? t("view.keptNote") : null}
                  onStart={(connectionId, modelId) =>
                    startView.mutate({
                      cameraId: camera.id,
                      body: { connection_id: connectionId, model_id: modelId },
                    })
                  }
                  onRetry={(failed, note) =>
                    startView.mutate({
                      cameraId: camera.id,
                      body: {
                        connection_id: failed.connection_id,
                        model_id: failed.model_id,
                        prompt: note ? withDirectorNote(failed.prompt, note) : null,
                      },
                    })
                  }
                />
              }
            />
          ) : (
            <WallsEditor
              draft={draft}
              onChange={(side, text) => setDraft((prev) => ({ ...prev, [side]: text }))}
              dirty={dirty}
              saving={saveWalls.isPending}
              error={errorOf(saveWalls.error, t("walls.saveAction"))}
              approvedViews={approvedViews}
              onSave={() =>
                saveWalls.mutate(wallsRequest(draft), {
                  // The stored text (whitespace collapsed) becomes the draft.
                  onSuccess: (data) => setDraft(wallsDraft(data.walls)),
                })
              }
              onReset={() => setDraft(saved)}
            />
          )}
        </div>
      </aside>

      <LeaveGuardDialog
        open={guard.blocked}
        title={t("leave.title")}
        description={t("leave.body")}
        confirmLabel={t("leave.confirm")}
        onStay={guard.stay}
        onLeave={guard.leave}
      />
    </div>
  );
}
