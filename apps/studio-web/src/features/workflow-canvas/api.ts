import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import {
  isWorkflowRunActive,
  useRunPollWindow,
  workflowRunRefetchInterval,
} from "@/features/workflow-canvas/run-polling";
import { apiGet, apiPatch, apiPost, apiPut } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import type { components } from "@/lib/api/schema";
import { useSessionStore } from "@/lib/stores/session-store";

export type WorkflowCreateRequest = components["schemas"]["WorkflowCreateIn"];
export type WorkflowCreateResponse = components["schemas"]["WorkflowCreateOut"];
export type WorkflowGraphUpdateRequest = components["schemas"]["WorkflowGraphUpdateIn"];
export type WorkflowGraphUpdateResponse = components["schemas"]["WorkflowGraphUpdateOut"];
export type WorkflowLayoutSaveResponse = components["schemas"]["WorkflowLayoutSaveOut"];
export type WorkflowRunRequest = components["schemas"]["WorkflowRunRequestIn"];
export type WorkflowDryRunResponse = components["schemas"]["WorkflowDryRunOut"];
export type WorkflowExecutionResponse = components["schemas"]["WorkflowExecutionOut"];
export type WorkflowRunResponse = WorkflowDryRunResponse | WorkflowExecutionResponse;
export type WorkflowApprovalResponse = components["schemas"]["WorkflowApprovalOut"];
export type WorkflowPreflightRequest = components["schemas"]["WorkflowPreflightIn"];
export type WorkflowPreflightResponse = components["schemas"]["WorkflowPreflightOut"];
export type WorkflowSpendingNode = components["schemas"]["WorkflowSpendingNodeOut"];
export type WorkflowRunSummary = components["schemas"]["WorkflowRunSummaryOut"];
export type WorkflowRunDetail = components["schemas"]["WorkflowRunDetailOut"];
export type WorkflowRunCancelResponse = components["schemas"]["WorkflowRunCancelOut"];
export type WorkflowNodeExecution = components["schemas"]["WorkflowNodeExecutionOut"];
export type WorkflowTemplate = NonNullable<WorkflowCreateRequest["template"]>;

export function useProjectWorkflow(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.projectWorkflow(sessionVersion, projectId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/workflows", {
        signal,
        pathParams: { project_id: projectId },
      }),
    retry: false,
  });
}

export function useCreateWorkflow(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.workflowActions(sessionVersion, projectId),
    mutationFn: ({
      request,
      projectId: scopeProjectId,
    }: {
      request: WorkflowCreateRequest;
      projectId: string;
      sessionVersion: number;
    }) =>
      apiPost("/api/v1/projects/{project_id}/workflows", request, {
        pathParams: { project_id: scopeProjectId },
      }),
    onSuccess: (data, variables) => {
      queryClient.setQueryData(
        queryKeys.projectWorkflow(variables.sessionVersion, variables.projectId),
        data,
      );
    },
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      request: WorkflowCreateRequest,
      callbacks?: {
        onSuccess?: (workflow: WorkflowCreateResponse) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { request, projectId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useSaveWorkflowLayout(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.workflowActions(sessionVersion, projectId),
    mutationFn: ({
      workflowId,
      uiLayout,
      projectId: scopeProjectId,
    }: {
      workflowId: string;
      uiLayout: Record<string, unknown>;
      projectId: string;
      sessionVersion: number;
    }) =>
      apiPatch<WorkflowLayoutSaveResponse>(
        "/api/v1/projects/{project_id}/workflows/{workflow_id}/layout",
        { ui_layout: uiLayout },
        {
          pathParams: { project_id: scopeProjectId, workflow_id: workflowId },
        },
      ),
    onSuccess: (data, variables) => {
      queryClient.setQueryData<WorkflowCreateResponse | undefined>(
        queryKeys.projectWorkflow(variables.sessionVersion, variables.projectId),
        (current) =>
          current && current.id === variables.workflowId
            ? {
                ...current,
                current_version: data.version_number,
                ui_layout: variables.uiLayout as WorkflowCreateResponse["ui_layout"],
              }
            : current,
      );
    },
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      workflowId: string,
      uiLayout: Record<string, unknown>,
      callbacks?: {
        onSuccess?: (result: WorkflowLayoutSaveResponse) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { workflowId, uiLayout, projectId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * Saves nodes, edges and layout as a new workflow version (`PUT .../graph`). The server
 * validates the DAG and answers 422 with the reason; on success the cached workflow takes the
 * saved graph with the new version, execution order and Merkle cache keys.
 */
export function useUpdateWorkflowGraph(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.workflowActions(sessionVersion, projectId),
    mutationFn: ({
      workflowId,
      request,
      projectId: scopeProjectId,
    }: {
      workflowId: string;
      request: WorkflowGraphUpdateRequest;
      projectId: string;
      sessionVersion: number;
    }) =>
      apiPut<WorkflowGraphUpdateResponse>(
        "/api/v1/projects/{project_id}/workflows/{workflow_id}/graph",
        request,
        {
          pathParams: { project_id: scopeProjectId, workflow_id: workflowId },
        },
      ),
    onSuccess: (data, variables) => {
      queryClient.setQueryData<WorkflowCreateResponse | undefined>(
        queryKeys.projectWorkflow(variables.sessionVersion, variables.projectId),
        (current) =>
          current && current.id === variables.workflowId
            ? savedWorkflow(current, variables.request, data)
            : current,
      );
    },
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      workflowId: string,
      request: WorkflowGraphUpdateRequest,
      callbacks?: {
        onSuccess?: (result: WorkflowGraphUpdateResponse) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { workflowId, request, projectId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/** The workflow as it is after a successful graph save. */
export function savedWorkflow(
  current: WorkflowCreateResponse,
  request: WorkflowGraphUpdateRequest,
  saved: WorkflowGraphUpdateResponse,
): WorkflowCreateResponse {
  return {
    ...current,
    current_version: saved.current_version,
    execution_order: saved.execution_order,
    cache_keys: saved.cache_keys,
    nodes: request.nodes as WorkflowCreateResponse["nodes"],
    edges: request.edges as WorkflowCreateResponse["edges"],
    ui_layout: (request.ui_layout ?? current.ui_layout) as WorkflowCreateResponse["ui_layout"],
  };
}

/** Node type catalog: ports, executor kind (real | gate | simulated), quota use, config schema. */
export function useWorkflowNodeTypes() {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.workflowNodeTypes(sessionVersion),
    queryFn: ({ signal }) => apiGet("/api/v1/workflow-node-types", { signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** Number of runs shown in the history panel (the server allows 1-100, newest first). */
export const WORKFLOW_RUN_HISTORY_LIMIT = 20;

/**
 * Run history and the selected run's node executions, both polled while a run is `running`
 * within one bounded window (see `run-polling.ts`). A failed refresh stops polling; the panel
 * shows the error and Retry restarts the window.
 */
export function useWorkflowRunHistory(
  projectId: string,
  workflowId: string | null,
  selectedRunId: string | null,
) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const [active, setActive] = useState(false);
  const pollWindow = useRunPollWindow(`${sessionVersion}:${projectId}:${workflowId ?? ""}`, active);
  const runsQuery = useQuery({
    queryKey: queryKeys.workflowRuns(sessionVersion, projectId, workflowId ?? ""),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/workflows/{workflow_id}/runs", {
        signal,
        pathParams: { project_id: projectId, workflow_id: workflowId! },
        query: { limit: WORKFLOW_RUN_HISTORY_LIMIT },
      }),
    enabled: Boolean(workflowId),
    retry: false,
    refetchInterval: (query) =>
      query.state.status === "error"
        ? false
        : workflowRunRefetchInterval(
            (query.state.data ?? []).map((run) => run.status),
            pollWindow.elapsedMs(),
          ),
    refetchIntervalInBackground: false,
  });
  const runQuery = useQuery({
    queryKey: queryKeys.workflowRun(
      sessionVersion,
      projectId,
      workflowId ?? "",
      selectedRunId ?? "",
    ),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/workflows/{workflow_id}/runs/{run_id}", {
        signal,
        pathParams: { project_id: projectId, workflow_id: workflowId!, run_id: selectedRunId! },
      }),
    enabled: Boolean(workflowId && selectedRunId),
    retry: false,
    refetchInterval: (query) =>
      query.state.status === "error"
        ? false
        : workflowRunRefetchInterval([query.state.data?.status], pollWindow.elapsedMs()),
    refetchIntervalInBackground: false,
  });
  const anyActive =
    (runsQuery.data ?? []).some((run) => isWorkflowRunActive(run.status)) ||
    isWorkflowRunActive(runQuery.data?.status);
  useEffect(() => setActive(anyActive), [anyActive]);

  const { refetch: refetchRuns } = runsQuery;
  const { refetch: refetchRun } = runQuery;
  const { restart } = pollWindow;
  const hasSelection = Boolean(selectedRunId);
  const refresh = useCallback(() => {
    restart();
    void refetchRuns();
    if (hasSelection) void refetchRun();
  }, [hasSelection, refetchRun, refetchRuns, restart]);
  return {
    runsQuery,
    runQuery,
    pollingStopped: pollWindow.stopped,
    restartPolling: restart,
    refresh,
  };
}

function useInvalidateWorkflowRuns(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  return useCallback(
    (workflowId: string) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.workflowRuns(sessionVersion, projectId, workflowId),
      }),
    [projectId, queryClient, sessionVersion],
  );
}

/**
 * `POST .../runs/preflight`: what a run would spend (provider, mock/live, connection, model,
 * shot count per spending node) and the `quota_confirmation` a non-dry run must echo. It never
 * executes or spends anything.
 */
export function usePreflightWorkflowRun(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const mutation = useMutation({
    mutationKey: queryKeys.workflowActions(sessionVersion, projectId),
    mutationFn: ({
      workflowId,
      request,
      projectId: scopeProjectId,
    }: {
      workflowId: string;
      request: WorkflowPreflightRequest;
      projectId: string;
    }) =>
      apiPost("/api/v1/projects/{project_id}/workflows/{workflow_id}/runs/preflight", request, {
        pathParams: { project_id: scopeProjectId, workflow_id: workflowId },
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      workflowId: string,
      request: WorkflowPreflightRequest,
      callbacks?: {
        onSuccess?: (result: WorkflowPreflightResponse) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { workflowId, request, projectId },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate],
  );
  return { ...mutation, mutate };
}

/**
 * `POST .../runs/{run_id}/cancel`. `cancelTasks` also cancels the generation tasks and the
 * export the run started. 409 `workflow_run_already_finished` means it ended first.
 */
export function useCancelWorkflowRun(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const invalidateRuns = useInvalidateWorkflowRuns(projectId);
  const mutation = useMutation({
    mutationKey: queryKeys.workflowActions(sessionVersion, projectId),
    mutationFn: ({
      workflowId,
      runId,
      cancelTasks,
      projectId: scopeProjectId,
    }: {
      workflowId: string;
      runId: string;
      cancelTasks: boolean;
      projectId: string;
    }) =>
      apiPost(
        "/api/v1/projects/{project_id}/workflows/{workflow_id}/runs/{run_id}/cancel",
        undefined,
        {
          pathParams: { project_id: scopeProjectId, workflow_id: workflowId, run_id: runId },
          query: { cancel_tasks: cancelTasks },
        },
      ),
    onSettled: (_data, _error, variables) => invalidateRuns(variables.workflowId),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      workflowId: string,
      runId: string,
      cancelTasks: boolean,
      callbacks?: {
        onSuccess?: (result: WorkflowRunCancelResponse) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { workflowId, runId, cancelTasks, projectId },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate],
  );
  return { ...mutation, mutate };
}

export function useExecuteWorkflow(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const invalidateRuns = useInvalidateWorkflowRuns(projectId);
  const mutation = useMutation({
    mutationKey: queryKeys.workflowActions(sessionVersion, projectId),
    mutationFn: ({
      workflowId,
      request,
      projectId: scopeProjectId,
    }: {
      workflowId: string;
      request: WorkflowRunRequest;
      projectId: string;
    }) =>
      apiPost("/api/v1/projects/{project_id}/workflows/{workflow_id}/runs", request, {
        pathParams: { project_id: scopeProjectId, workflow_id: workflowId },
      }),
    onSuccess: (_data, variables) => invalidateRuns(variables.workflowId),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      workflowId: string,
      request: WorkflowRunRequest,
      callbacks?: {
        onSuccess?: (result: WorkflowRunResponse) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { workflowId, request, projectId },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate],
  );
  return { ...mutation, mutate };
}

export function useApproveWorkflowGate(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const invalidateRuns = useInvalidateWorkflowRuns(projectId);
  const mutation = useMutation({
    mutationKey: queryKeys.workflowActions(sessionVersion, projectId),
    mutationFn: ({
      workflowId,
      runId,
      nodeId,
      projectId: scopeProjectId,
    }: {
      workflowId: string;
      runId: string;
      nodeId: string;
      projectId: string;
    }) =>
      apiPost(
        "/api/v1/projects/{project_id}/workflows/{workflow_id}/runs/{run_id}/nodes/{node_id}/approve",
        undefined,
        {
          pathParams: {
            project_id: scopeProjectId,
            workflow_id: workflowId,
            run_id: runId,
            node_id: nodeId,
          },
        },
      ),
    // A rejected approve (409: already approved or no longer waiting) also means the run moved.
    onSettled: (_data, _error, variables) => invalidateRuns(variables.workflowId),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      workflowId: string,
      runId: string,
      nodeId: string,
      callbacks?: {
        onSuccess?: (result: WorkflowApprovalResponse) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { workflowId, runId, nodeId, projectId },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate],
  );
  return { ...mutation, mutate };
}
