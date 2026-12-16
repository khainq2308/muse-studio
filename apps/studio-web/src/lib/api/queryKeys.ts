export const queryKeys = {
  health: ["system", "health"] as const,
  projects: (sessionVersion: number) => ["projects", sessionVersion] as const,
  /** Every project's revision history (prefix; create/duplicate write a new revision). */
  projectRevisionsPrefix: (sessionVersion: number) =>
    ["project-revisions", sessionVersion] as const,
  projectRevisions: (sessionVersion: number, projectId: string) =>
    ["project-revisions", sessionVersion, projectId] as const,
  projectActions: (sessionVersion: number) => ["project-actions", sessionVersion] as const,
  connections: (sessionVersion: number) => ["connections", sessionVersion] as const,
  /** Usage of the muse.ai accounts behind a connection (`GET /api/v1/connections/{id}/quota`). */
  connectionQuota: (sessionVersion: number, connectionId: string) =>
    ["connection-quota", sessionVersion, connectionId] as const,
  /** Mutation key for "read again" of a connection's account usage. */
  connectionQuotaRefresh: (sessionVersion: number, connectionId: string) =>
    ["connection-quota-refresh", sessionVersion, connectionId] as const,
  /** Mutation key for taking shots from suggested set cameras. */
  applyCameraSuggestions: (sessionVersion: number, projectId: string) =>
    ["apply-camera-suggestions", sessionVersion, projectId] as const,
  connectionAccounts: (sessionVersion: number, connectionId: string) =>
    ["connection-accounts", sessionVersion, connectionId] as const,
  connectionActions: (sessionVersion: number) => ["connection-actions", sessionVersion] as const,
  queueTasksPrefix: (sessionVersion: number, projectId: string) =>
    ["queue-tasks", sessionVersion, projectId] as const,
  queueTasks: (sessionVersion: number, projectId: string, stateFilter: string, offset: number) =>
    ["queue-tasks", sessionVersion, projectId, stateFilter, offset] as const,
  /** Newest tasks of a project for per-shot status; under the queue-tasks prefix. */
  recentProjectTasks: (sessionVersion: number, projectId: string) =>
    ["queue-tasks", sessionVersion, projectId, "recent"] as const,
  /** Mutation key for pause/resume/cancel actions, used to track every in-flight action. */
  queueTaskActions: (sessionVersion: number, projectId: string) =>
    ["queue-task-actions", sessionVersion, projectId] as const,
  /** Mutation key for operator replies to awaiting-input tasks. */
  queueTaskReplies: (sessionVersion: number, projectId: string) =>
    ["queue-task-replies", sessionVersion, projectId] as const,
  /** Every shot of a project; a shot edit recompiles neighbours, so invalidate the whole list. */
  projectShots: (sessionVersion: number, projectId: string) =>
    ["project-shots", sessionVersion, projectId] as const,
  /**
   * Set cameras suggested for shots (`GET /api/v1/projects/{project_id}/set-camera-suggestions`);
   * under the shot list key, so every shot edit that refreshes the shots refreshes these too.
   */
  setCameraSuggestions: (sessionVersion: number, projectId: string) =>
    ["project-shots", sessionVersion, projectId, "set-camera-suggestions"] as const,
  /** Mutation key for shot board generation requests (single enqueue and batch launch). */
  shotBoardGeneration: (sessionVersion: number, projectId: string) =>
    ["shot-board-generation", sessionVersion, projectId] as const,
  /** Every take list of a project's shots (prefix for invalidation after take changes). */
  shotTakesPrefix: (sessionVersion: number, projectId: string) =>
    ["shot-takes", sessionVersion, projectId] as const,
  shotTakes: (sessionVersion: number, projectId: string, shotId: string) =>
    ["shot-takes", sessionVersion, projectId, shotId] as const,
  /** Every A/B comparison of a project's takes (prefix for invalidation). */
  shotTakeComparePrefix: (sessionVersion: number, projectId: string) =>
    ["shot-take-compare", sessionVersion, projectId] as const,
  shotTakeCompare: (
    sessionVersion: number,
    projectId: string,
    shotId: string,
    takeAId: string,
    takeBId: string,
  ) => ["shot-take-compare", sessionVersion, projectId, shotId, takeAId, takeBId] as const,
  /** Authenticated asset bytes for an on-demand preview; assets are immutable by ID. */
  assetMedia: (sessionVersion: number, assetId: string, maxBytes: number) =>
    ["asset-media", sessionVersion, assetId, maxBytes] as const,
  /** Mutation key for take selection and continuity flags of a project. */
  shotTakeActions: (sessionVersion: number, projectId: string) =>
    ["shot-take-actions", sessionVersion, projectId] as const,
  /** Story Bible entries of a project (`GET /api/v1/projects/{project_id}/story-bible`). */
  storyBible: (sessionVersion: number, projectId: string) =>
    ["story-bible", sessionVersion, projectId] as const,
  /** Set design of a location (`GET /api/v1/projects/{project_id}/locations/{code_name}/set`). */
  setDesign: (sessionVersion: number, projectId: string, codeName: string) =>
    ["set-design", sessionVersion, projectId, codeName] as const,
  /** Character DNA version 2 profile (`GET /api/v1/projects/{project_id}/story-bible/{code_name}/dna`). */
  characterDna: (sessionVersion: number, projectId: string, codeName: string) =>
    ["character-dna", sessionVersion, projectId, codeName] as const,
  /** Saved script revisions of a project (`GET /api/v1/projects/{project_id}/script-revisions`). */
  scriptRevisions: (sessionVersion: number, projectId: string) =>
    ["script-revisions", sessionVersion, projectId] as const,
  /** MuseFlow v2 template (`GET /api/v1/projects/{project_id}/scripts/v2-template`). */
  scriptV2Template: (sessionVersion: number, projectId: string) =>
    ["script-v2-template", sessionVersion, projectId] as const,
  /** Latest story-logic review of the script (`GET /api/v1/projects/{project_id}/logic-review`). */
  logicReview: (sessionVersion: number, projectId: string) =>
    ["logic-review", sessionVersion, projectId] as const,
  /** One script normalization job (`GET /api/v1/projects/{project_id}/scripts/normalize/{job_id}`). */
  scriptNormalization: (sessionVersion: number, projectId: string, jobId: string) =>
    ["script-normalization", sessionVersion, projectId, jobId] as const,
  /** One reference image job (`GET /api/v1/projects/{project_id}/reference-image-jobs/{job_id}`). */
  referenceImageJob: (sessionVersion: number, projectId: string, jobId: string) =>
    ["reference-image-job", sessionVersion, projectId, jobId] as const,
  /** Reference image jobs of a project, newest first (`GET .../reference-image-jobs`). */
  referenceImageJobs: (sessionVersion: number, projectId: string, targetKind: string) =>
    ["reference-image-jobs", sessionVersion, projectId, targetKind] as const,
  /** One shot's first-frame jobs (its frame history); refreshed with the project's first-frame jobs. */
  shotFirstFrameHistory: (sessionVersion: number, projectId: string, shotId: string) =>
    ["reference-image-jobs", sessionVersion, projectId, "shot_first_frame", shotId] as const,
  /** Mutation key for generated Story Bible references and shot first frames. */
  referenceImageActions: (sessionVersion: number, projectId: string) =>
    ["reference-image-actions", sessionVersion, projectId] as const,
  /** Mutation key for Script Studio actions (Story Bible upsert, script import, reference upload). */
  scriptStudioActions: (sessionVersion: number, projectId: string) =>
    ["script-studio-actions", sessionVersion, projectId] as const,
  /** Latest timeline sequence of a project (`GET /api/v1/projects/{project_id}/timeline`). */
  projectTimeline: (sessionVersion: number, projectId: string) =>
    ["project-timeline", sessionVersion, projectId] as const,
  /** Assets of a project, optionally by type (`GET /api/v1/projects/{project_id}/assets`). */
  projectAssets: (sessionVersion: number, projectId: string, assetType: string | null) =>
    ["project-assets", sessionVersion, projectId, assetType] as const,
  /** Project export history (`GET /api/v1/projects/{project_id}/timeline/exports`). */
  timelineExports: (sessionVersion: number, projectId: string) =>
    ["timeline-exports", sessionVersion, projectId] as const,
  /** Export job status (`GET /api/v1/projects/{project_id}/timeline/exports/{export_id}`). */
  timelineExport: (sessionVersion: number, projectId: string, exportId: string) =>
    ["timeline-export", sessionVersion, projectId, exportId] as const,
  /** Mutation key for timeline assemble and export launch. */
  timelineActions: (sessionVersion: number, projectId: string) =>
    ["timeline-actions", sessionVersion, projectId] as const,
  /** Latest workflow of a project (`GET /api/v1/projects/{project_id}/workflows`). */
  projectWorkflow: (sessionVersion: number, projectId: string) =>
    ["project-workflow", sessionVersion, projectId] as const,
  /** Mutation key for workflow creation, graph update, layout save, run, and gate approval. */
  workflowActions: (sessionVersion: number, projectId: string) =>
    ["workflow-actions", sessionVersion, projectId] as const,
  /** Node type catalog (`GET /api/v1/workflow-node-types`); project-independent. */
  workflowNodeTypes: (sessionVersion: number) => ["workflow-node-types", sessionVersion] as const,
  /** Run history of one workflow (`GET .../workflows/{workflow_id}/runs`); prefix of the run detail. */
  workflowRuns: (sessionVersion: number, projectId: string, workflowId: string) =>
    ["workflow-runs", sessionVersion, projectId, workflowId] as const,
  /** One run with its node executions (`GET .../workflows/{workflow_id}/runs/{run_id}`). */
  workflowRun: (sessionVersion: number, projectId: string, workflowId: string, runId: string) =>
    ["workflow-runs", sessionVersion, projectId, workflowId, "run", runId] as const,
  /** Project backups (`GET /api/v1/projects/{project_id}/backups`). */
  projectBackups: (sessionVersion: number, projectId: string) =>
    ["project-backups", sessionVersion, projectId] as const,
  /** System metrics summary (`GET /api/v1/metrics/summary`). */
  metricsSummary: (sessionVersion: number) => ["metrics-summary", sessionVersion] as const,
  /** System diagnostics (`GET /api/v1/system/diagnostics`). */
  systemDiagnostics: (sessionVersion: number) => ["system-diagnostics", sessionVersion] as const,
  /** Structured operational logs (`GET /api/v1/system/logs`). */
  systemLogs: (sessionVersion: number, projectId: string, level: string) =>
    ["system-logs", sessionVersion, projectId, level] as const,
  /** Mutation key for backups, orphan media scan/cleanup, and asset management. */
  systemOpsActions: (sessionVersion: number, projectId: string) =>
    ["system-ops-actions", sessionVersion, projectId] as const,
};
