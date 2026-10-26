import { beforeEach, describe, expect, it, vi } from "vitest";
import { useOpenOverlayStore } from "@/lib/stores/open-overlay-store";
import { isChunkLoadError, loadWithRetry, resetLazyReloadGuard } from "@/lib/lazy-with-retry";

const chunkError = () => new TypeError("Failed to fetch dynamically imported module: /a.js");

beforeEach(() => resetLazyReloadGuard());

describe("isChunkLoadError", () => {
  it("recognises browser and bundler chunk failures only", () => {
    expect(isChunkLoadError(chunkError())).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(Object.assign(new Error("x"), { name: "ChunkLoadError" }))).toBe(true);
    expect(isChunkLoadError(new Error("Loading chunk 12 failed."))).toBe(true);
    expect(isChunkLoadError(new Error("boom"))).toBe(false);
    expect(isChunkLoadError("Failed to fetch dynamically imported module")).toBe(false);
  });
});

describe("loadWithRetry", () => {
  it("returns the module without retrying when the import works", async () => {
    const factory = vi.fn().mockResolvedValue({ default: "ok" });
    await expect(loadWithRetry(factory)).resolves.toEqual({ default: "ok" });
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("retries a chunk failure once and succeeds without reloading", async () => {
    const factory = vi
      .fn()
      .mockRejectedValueOnce(chunkError())
      .mockResolvedValue({ default: "ok" });
    const reload = vi.fn();
    await expect(loadWithRetry(factory, { reload })).resolves.toEqual({ default: "ok" });
    expect(factory).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads once when the retry fails too, leaving the promise pending", async () => {
    const factory = vi.fn().mockRejectedValue(chunkError());
    const reload = vi.fn();
    const result = loadWithRetry(factory, { reload, alreadyReloaded: () => false });
    const settled = vi.fn();
    void result.then(settled, settled);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(factory).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();

    // A second failing import on the same page does not reload again.
    await expect(loadWithRetry(factory, { reload, alreadyReloaded: () => false })).rejects.toThrow(
      /dynamically imported/,
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("throws instead of reloading when this page load already was a reload", async () => {
    const factory = vi.fn().mockRejectedValue(chunkError());
    const reload = vi.fn();
    await expect(loadWithRetry(factory, { reload, alreadyReloaded: () => true })).rejects.toThrow(
      /dynamically imported/,
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not auto-reload while offline: the error page offers the reload instead", async () => {
    const factory = vi.fn().mockRejectedValue(chunkError());
    const reload = vi.fn();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      await expect(
        loadWithRetry(factory, { reload, alreadyReloaded: () => false }),
      ).rejects.toThrow(/dynamically imported/);
    } finally {
      online.mockRestore();
    }
    expect(reload).not.toHaveBeenCalled();

    // Back online, the same page may still auto-reload once.
    void loadWithRetry(factory, { reload, alreadyReloaded: () => false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not auto-reload while an inline overlay or form is open", async () => {
    const factory = vi.fn().mockRejectedValue(chunkError());
    const reload = vi.fn();
    useOpenOverlayStore.getState().add("edit-form");
    try {
      await expect(
        loadWithRetry(factory, { reload, alreadyReloaded: () => false }),
      ).rejects.toThrow(/dynamically imported/);
    } finally {
      useOpenOverlayStore.getState().remove("edit-form");
    }
    expect(reload).not.toHaveBeenCalled();
  });

  it("honours an injected unsaved-work signal", async () => {
    const factory = vi.fn().mockRejectedValue(chunkError());
    const reload = vi.fn();
    await expect(
      loadWithRetry(factory, { reload, alreadyReloaded: () => false, hasUnsavedWork: () => true }),
    ).rejects.toThrow(/dynamically imported/);
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not retry or reload for a non-chunk error", async () => {
    const factory = vi.fn().mockRejectedValue(new Error("syntax error in module"));
    const reload = vi.fn();
    await expect(loadWithRetry(factory, { reload })).rejects.toThrow("syntax error");
    expect(factory).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });
});
