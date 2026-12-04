import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useReferenceImageJobList } from "@/entities/reference-image/api";
import {
  isReferenceImageJobFinished,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";
import { apiGet, apiPost } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import type { components } from "@/lib/api/schema";
import { useSessionStore } from "@/lib/stores/session-store";

export type CharacterDnaOut = components["schemas"]["CharacterDnaOut"];
export type DnaFieldsIn = components["schemas"]["DnaFieldsIn"];
export type DnaChangeIn = components["schemas"]["DnaChangeIn"];
export type DnaApproveIn = components["schemas"]["DnaApproveIn"];
export type DnaRuleIdsIn = components["schemas"]["DnaRuleIdsIn"];
export type CharacterSheetGenerateIn = components["schemas"]["CharacterSheetGenerateIn"];
export type DnaReferenceClassifyIn = components["schemas"]["DnaReferenceClassifyIn"];
export type DnaConflictIn = components["schemas"]["DnaConflictIn"];

/** The version-2 profile (`services/character_dna.py` `CharacterDnaV2`, spec section 3). */
export type DnaProfileV2 = components["schemas"]["CharacterDnaV2"];
export type DnaReference = components["schemas"]["Reference"];
export type DnaRule = components["schemas"]["Rule"];
export type DnaOutfit = components["schemas"]["Outfit"];
export type DnaSignatureProp = components["schemas"]["SignatureProp"];
export type DnaFieldStatus = components["schemas"]["ProvenanceRecord"]["status"];
export type DnaReferenceKind = DnaReference["kind"];
export type DnaReferenceStatus = DnaReference["status"];
export type DnaFacePanel = NonNullable<DnaReference["panels"]>[number];
export type DnaRuleCategory = DnaRule["category"];
export type DnaRuleSeverity = DnaRule["severity"];
/** The kinds of sheet the backend can draw (`POST .../sheets`). */
export type DnaSheetKind = CharacterSheetGenerateIn["kind"];

/** Get Character DNA profile (`GET /api/v1/projects/{project_id}/story-bible/{code_name}/dna`). */
export function useCharacterDna(projectId: string, codeName: string | undefined) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.characterDna(sessionVersion, projectId, codeName ?? ""),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/story-bible/{code_name}/dna", {
        signal,
        pathParams: { project_id: projectId, code_name: codeName! },
      }),
    enabled: Boolean(codeName),
  });
}

/** Change DNA fields (`POST /api/v1/projects/{project_id}/story-bible/{code_name}/dna/fields`). */
export function useChangeCharacterDnaFields(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: (payload: DnaFieldsIn) =>
      apiPost("/api/v1/projects/{project_id}/story-bible/{code_name}/dna/fields", payload, {
        pathParams: { project_id: projectId, code_name: codeName },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/** Approve DNA fields (`POST /api/v1/projects/{project_id}/story-bible/{code_name}/dna/approve`). */
export function useApproveCharacterDnaFields(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: (payload: DnaApproveIn) =>
      apiPost("/api/v1/projects/{project_id}/story-bible/{code_name}/dna/approve", payload, {
        pathParams: { project_id: projectId, code_name: codeName },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/** Upgrade character DNA to v2 (`POST /api/v1/projects/{project_id}/story-bible/{code_name}/dna/upgrade`). */
export function useUpgradeCharacterDna(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: (dryRun: boolean = false) =>
      apiPost(
        "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/upgrade",
        { dry_run: dryRun },
        { pathParams: { project_id: projectId, code_name: codeName } },
      ),
    onSuccess: (data) => {
      if (!data.dry_run) {
        queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
        void queryClient.invalidateQueries({
          queryKey: queryKeys.storyBible(sessionVersion, projectId),
        });
      }
    },
  });
}

/** Propose rules from DNA (`POST /api/v1/projects/{project_id}/story-bible/{code_name}/dna/rules/propose`). */
export function useProposeCharacterRules(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: () =>
      apiPost(
        "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/rules/propose",
        undefined,
        {
          pathParams: { project_id: projectId, code_name: codeName },
        },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/** Approve rules (`POST /api/v1/projects/{project_id}/story-bible/{code_name}/dna/rules/approve`). */
export function useApproveCharacterRules(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: (ruleIds: string[]) =>
      apiPost(
        "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/rules/approve",
        { rule_ids: ruleIds },
        { pathParams: { project_id: projectId, code_name: codeName } },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/** Delete rules (`POST /api/v1/projects/{project_id}/story-bible/{code_name}/dna/rules/delete`). */
export function useDeleteCharacterRules(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: (ruleIds: string[]) =>
      apiPost(
        "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/rules/delete",
        { rule_ids: ruleIds },
        { pathParams: { project_id: projectId, code_name: codeName } },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/** Generate Character Sheets (`POST /api/v1/projects/{project_id}/story-bible/{code_name}/sheets`). */
export function useGenerateCharacterSheet(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: (payload: CharacterSheetGenerateIn) =>
      apiPost("/api/v1/projects/{project_id}/story-bible/{code_name}/sheets", payload, {
        pathParams: { project_id: projectId, code_name: codeName },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.referenceImageJobs(sessionVersion, projectId, "all"),
      });
    },
  });
}

/** Import legacy references (`POST .../dna/references/import-legacy`). */
export function useImportLegacyReferences(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: () =>
      apiPost(
        "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/references/import-legacy",
        undefined,
        { pathParams: { project_id: projectId, code_name: codeName } },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/** Approve a reference image (`POST .../dna/references/{asset_id}/approve`). */
export function useApproveReference(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: (assetId: string) =>
      apiPost(
        "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/references/{asset_id}/approve",
        undefined,
        { pathParams: { project_id: projectId, code_name: codeName, asset_id: assetId } },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/** Reject a reference image (`POST .../dna/references/{asset_id}/reject`). */
export function useRejectReference(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: (assetId: string) =>
      apiPost(
        "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/references/{asset_id}/reject",
        undefined,
        { pathParams: { project_id: projectId, code_name: codeName, asset_id: assetId } },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/** Classify a reference image (`POST .../dna/references/{asset_id}/classify`). */
export function useClassifyReference(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: ({ assetId, payload }: { assetId: string; payload: DnaReferenceClassifyIn }) =>
      apiPost(
        "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/references/{asset_id}/classify",
        payload,
        { pathParams: { project_id: projectId, code_name: codeName, asset_id: assetId } },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/** Confirm a reference conflict on a DNA field path (`POST .../dna/references/{asset_id}/conflicts`). */
export function useConfirmReferenceConflict(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  return useMutation({
    mutationFn: ({ assetId, path }: { assetId: string; path: string }) =>
      apiPost(
        "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/references/{asset_id}/conflicts",
        { path },
        { pathParams: { project_id: projectId, code_name: codeName, asset_id: assetId } },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.characterDna(sessionVersion, projectId, codeName), data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    },
  });
}

/**
 * The character's sheet jobs (`POST .../sheets` stages them as `bible_entry` jobs with a `sheet`
 * spec), newest first, read from the project's job list so the progress survives a reload and is
 * the same in every panel. The list polls while a job is in flight; when one finishes the profile
 * is refetched, because the worker adds its image to `references[]` as a candidate.
 */
export function useCharacterSheetJobs(projectId: string, entryId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const list = useReferenceImageJobList(projectId);
  const jobs = useMemo<ReferenceImageJob[]>(
    () =>
      (list.data?.items ?? []).filter(
        (job) => job.target_kind === "bible_entry" && job.target_id === entryId && job.sheet,
      ),
    [entryId, list.data],
  );
  const seenFinished = useRef<Set<string> | null>(null);
  useEffect(() => {
    const finished = new Set(jobs.filter(isReferenceImageJobFinished).map((job) => job.id));
    const before = seenFinished.current;
    seenFinished.current = finished;
    if (before === null) return;
    if ([...finished].some((id) => !before.has(id))) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characterDna(sessionVersion, projectId, codeName),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.storyBible(sessionVersion, projectId),
      });
    }
  }, [codeName, jobs, projectId, queryClient, sessionVersion]);
  return { jobs, isError: list.isError, refetch: list.refetch };
}
