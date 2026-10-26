import { beforeEach, describe, expect, it } from "vitest";
import {
  composerDraftKey,
  composerText,
  isComposerDraftDirty,
  useComposerDraftStore,
} from "@/features/shot-board/composer-draft-store";

beforeEach(() => useComposerDraftStore.setState({ drafts: {} }));

describe("composer draft store", () => {
  it("keeps drafts per project and shot", () => {
    const { setDraft } = useComposerDraftStore.getState();
    setDraft("p1", "s1", "one");
    setDraft("p1", "s2", "two");
    setDraft("p2", "s1", "three");
    const { drafts } = useComposerDraftStore.getState();
    expect(drafts[composerDraftKey("p1", "s1")]).toBe("one");
    expect(drafts[composerDraftKey("p1", "s2")]).toBe("two");
    expect(drafts[composerDraftKey("p2", "s1")]).toBe("three");
  });

  it("clears one entry and ignores a missing one", () => {
    const { setDraft, clearDraft } = useComposerDraftStore.getState();
    setDraft("p1", "s1", "one");
    const before = useComposerDraftStore.getState().drafts;
    clearDraft("p1", "missing");
    expect(useComposerDraftStore.getState().drafts).toBe(before);
    clearDraft("p1", "s1");
    expect(useComposerDraftStore.getState().drafts).toEqual({});
  });

  it("prunes drafts of shots that no longer exist in a project and keeps everything else", () => {
    const { setDraft, pruneProjectDrafts } = useComposerDraftStore.getState();
    setDraft("p1", "s1", "kept");
    setDraft("p1", "gone", "deleted shot");
    setDraft("p2", "other", "another project");
    pruneProjectDrafts("p1", ["s1", "s2"]);
    expect(useComposerDraftStore.getState().drafts).toEqual({
      [composerDraftKey("p1", "s1")]: "kept",
      [composerDraftKey("p2", "other")]: "another project",
    });
  });

  it("returns the same state when there is nothing to prune", () => {
    const { setDraft, pruneProjectDrafts } = useComposerDraftStore.getState();
    setDraft("p1", "s1", "kept");
    const before = useComposerDraftStore.getState().drafts;
    pruneProjectDrafts("p1", ["s1"]);
    expect(useComposerDraftStore.getState().drafts).toBe(before);
  });

  it("follows the saved action without a draft and prefers the draft otherwise", () => {
    expect(composerText(undefined, "saved")).toBe("saved");
    expect(composerText("typed", "saved")).toBe("typed");
    expect(composerText("", "saved")).toBe("");
  });

  it("is dirty only when the draft differs from the saved action", () => {
    expect(isComposerDraftDirty(undefined, "saved")).toBe(false);
    expect(isComposerDraftDirty("saved ", "saved")).toBe(false);
    expect(isComposerDraftDirty("typed", "saved")).toBe(true);
    expect(isComposerDraftDirty("", "saved")).toBe(true);
  });
});
