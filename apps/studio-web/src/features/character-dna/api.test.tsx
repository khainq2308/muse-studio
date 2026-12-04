import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));

vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  apiGet: mocks.apiGet,
  apiPost: mocks.apiPost,
}));

import {
  useCharacterDna,
  useChangeCharacterDnaFields,
  useApproveCharacterDnaFields,
  useUpgradeCharacterDna,
  useProposeCharacterRules,
  useApproveCharacterRules,
  useDeleteCharacterRules,
  useGenerateCharacterSheet,
  useCharacterSheetJobs,
} from "@/features/character-dna/api";
import { dnaOut, dnaProfile } from "@/features/character-dna/test-fixtures";
import { queryKeys } from "@/lib/api/queryKeys";
import { useSessionStore } from "@/lib/stores/session-store";

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return { queryClient, invalidate, wrapper };
}

describe("Character DNA API hooks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({ sessionVersion: 1 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches character DNA profile", async () => {
    const dnaData = dnaOut(
      "char_conan",
      dnaProfile({ identity: { canonical_name: "Conan Edogawa" } }),
    );
    mocks.apiGet.mockResolvedValueOnce(dnaData);

    const { wrapper } = setup();
    const { result } = renderHook(() => useCharacterDna("proj_1", "char_conan"), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(dnaData);
    expect(mocks.apiGet).toHaveBeenCalledWith(
      "/api/v1/projects/{project_id}/story-bible/{code_name}/dna",
      expect.objectContaining({
        pathParams: { project_id: "proj_1", code_name: "char_conan" },
      }),
    );
  });

  it("changes character DNA fields and invalidates story bible", async () => {
    const updatedDna = {
      code_name: "char_conan",
      schema_version: 2,
      profile: { identity: { name: "Conan Edogawa", apparent_age: "7" } },
      readiness: [],
      dry_run: false,
    };
    mocks.apiPost.mockResolvedValueOnce(updatedDna);

    const { queryClient, invalidate, wrapper } = setup();
    const { result } = renderHook(() => useChangeCharacterDnaFields("proj_1", "char_conan"), {
      wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync({
        changes: [{ path: "identity.apparent_age", value: "7", quote: "" }],
      });
    });

    expect(mocks.apiPost).toHaveBeenCalledWith(
      "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/fields",
      { changes: [{ path: "identity.apparent_age", value: "7", quote: "" }] },
      expect.objectContaining({
        pathParams: { project_id: "proj_1", code_name: "char_conan" },
      }),
    );

    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: queryKeys.storyBible(1, "proj_1"),
      }),
    );
    expect(queryClient.getQueryData(queryKeys.characterDna(1, "proj_1", "char_conan"))).toEqual(
      updatedDna,
    );
  });

  it("approves proposed fields and updates local cache", async () => {
    const approvedDna = {
      code_name: "char_conan",
      schema_version: 2,
      profile: {},
      readiness: [],
      dry_run: false,
    };
    mocks.apiPost.mockResolvedValueOnce(approvedDna);

    const { queryClient, wrapper } = setup();
    const { result } = renderHook(() => useApproveCharacterDnaFields("proj_1", "char_conan"), {
      wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync({ paths: ["identity.role"] });
    });

    expect(mocks.apiPost).toHaveBeenCalledWith(
      "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/approve",
      { paths: ["identity.role"] },
      expect.objectContaining({
        pathParams: { project_id: "proj_1", code_name: "char_conan" },
      }),
    );
    expect(queryClient.getQueryData(queryKeys.characterDna(1, "proj_1", "char_conan"))).toEqual(
      approvedDna,
    );
  });

  it("upgrades character DNA to v2", async () => {
    const v2Dna = {
      code_name: "char_conan",
      schema_version: 2,
      profile: {},
      readiness: [],
      dry_run: false,
    };
    mocks.apiPost.mockResolvedValueOnce(v2Dna);

    const { invalidate, wrapper } = setup();
    const { result } = renderHook(() => useUpgradeCharacterDna("proj_1", "char_conan"), {
      wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync(false);
    });

    expect(mocks.apiPost).toHaveBeenCalledWith(
      "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/upgrade",
      { dry_run: false },
      expect.objectContaining({
        pathParams: { project_id: "proj_1", code_name: "char_conan" },
      }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: queryKeys.storyBible(1, "proj_1"),
      }),
    );
  });

  it("proposes, approves and deletes rules", async () => {
    const dnaWithRules = {
      code_name: "char_conan",
      schema_version: 2,
      profile: { rules: [{ id: "RULE_1", status: "proposed" }] },
      readiness: [],
      dry_run: false,
    };
    mocks.apiPost.mockResolvedValue(dnaWithRules);

    const { wrapper } = setup();
    const { result: proposeHook } = renderHook(
      () => useProposeCharacterRules("proj_1", "char_conan"),
      { wrapper },
    );
    await act(async () => {
      await proposeHook.current.mutateAsync();
    });
    expect(mocks.apiPost).toHaveBeenCalledWith(
      "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/rules/propose",
      undefined,
      expect.anything(),
    );

    const { result: approveHook } = renderHook(
      () => useApproveCharacterRules("proj_1", "char_conan"),
      { wrapper },
    );
    await act(async () => {
      await approveHook.current.mutateAsync(["RULE_1"]);
    });
    expect(mocks.apiPost).toHaveBeenCalledWith(
      "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/rules/approve",
      { rule_ids: ["RULE_1"] },
      expect.anything(),
    );

    const { result: deleteHook } = renderHook(
      () => useDeleteCharacterRules("proj_1", "char_conan"),
      { wrapper },
    );
    await act(async () => {
      await deleteHook.current.mutateAsync(["RULE_1"]);
    });
    expect(mocks.apiPost).toHaveBeenCalledWith(
      "/api/v1/projects/{project_id}/story-bible/{code_name}/dna/rules/delete",
      { rule_ids: ["RULE_1"] },
      expect.anything(),
    );
  });

  it("queues character sheets and refreshes the job list; the DNA itself waits for the jobs", async () => {
    mocks.apiPost.mockResolvedValueOnce([{ id: "rij_1", state: "queued" }]);

    const { invalidate, wrapper } = setup();
    const { result } = renderHook(() => useGenerateCharacterSheet("proj_1", "char_conan"), {
      wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync({
        connection_id: "conn_1",
        kind: "turnaround",
        count: 1,
      });
    });

    expect(mocks.apiPost).toHaveBeenCalledWith(
      "/api/v1/projects/{project_id}/story-bible/{code_name}/sheets",
      { connection_id: "conn_1", kind: "turnaround", count: 1 },
      expect.anything(),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: queryKeys.referenceImageJobs(1, "proj_1", "all"),
      }),
    );
    expect(invalidate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: queryKeys.characterDna(1, "proj_1", "char_conan"),
      }),
    );
  });

  it("useCharacterSheetJobs keeps this character's sheet jobs and refreshes the DNA when one finishes", async () => {
    const sheet = { kind: "turnaround" };
    const running = {
      id: "rij_1",
      target_kind: "bible_entry",
      target_id: "sb_conan",
      sheet,
      state: "running",
      stale: false,
    };
    const otherEntry = { ...running, id: "rij_2", target_id: "sb_ran" };
    const notASheet = { ...running, id: "rij_3", sheet: null };
    mocks.apiGet
      .mockResolvedValueOnce({ items: [running, otherEntry, notASheet] })
      .mockResolvedValueOnce({
        items: [{ ...running, state: "succeeded" }, otherEntry, notASheet],
      });

    const { invalidate, wrapper } = setup();
    const { result } = renderHook(() => useCharacterSheetJobs("proj_1", "sb_conan", "char_conan"), {
      wrapper,
    });

    await waitFor(() => expect(result.current.jobs.map((job) => job.id)).toEqual(["rij_1"]));
    expect(invalidate).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: queryKeys.characterDna(1, "proj_1", "char_conan"),
        }),
      ),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: queryKeys.storyBible(1, "proj_1") }),
    );
  });
});
