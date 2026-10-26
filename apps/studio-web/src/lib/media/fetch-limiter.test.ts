import { describe, expect, it } from "vitest";
import { createFetchLimiter } from "@/lib/media/fetch-limiter";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("createFetchLimiter", () => {
  it("runs at most N tasks at once and starts queued ones first in first out", async () => {
    const limiter = createFetchLimiter(2);
    const started: number[] = [];
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const results = gates.map((gate, index) =>
      limiter.run(async () => {
        started.push(index);
        await gate.promise;
        return index;
      }),
    );
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    expect(limiter.active).toBe(2);
    expect(limiter.queued).toBe(2);

    gates[0]!.resolve();
    await results[0];
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2]);

    gates.forEach((gate) => gate.resolve());
    expect(await Promise.all(results)).toEqual([0, 1, 2, 3]);
    expect(limiter.active).toBe(0);
    expect(limiter.queued).toBe(0);
  });

  it("drops an aborted task while it is still queued without ever starting it", async () => {
    const limiter = createFetchLimiter(1);
    const gate = deferred();
    const first = limiter.run(() => gate.promise);
    const controller = new AbortController();
    let started = false;
    const queued = limiter.run(async () => {
      started = true;
    }, controller.signal);

    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(limiter.queued).toBe(0);

    gate.resolve();
    await first;
    expect(started).toBe(false);
  });

  it("rejects at once for an already aborted signal and frees the slot after a failure", async () => {
    const limiter = createFetchLimiter(1);
    const controller = new AbortController();
    controller.abort();
    await expect(limiter.run(async () => 1, controller.signal)).rejects.toBeDefined();

    await expect(limiter.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await limiter.run(async () => "next")).toBe("next");
    expect(limiter.active).toBe(0);
  });

  it("rejects a non-positive concurrency", () => {
    expect(() => createFetchLimiter(0)).toThrow();
  });
});
