/**
 * First-in-first-out limiter for concurrent asset fetches. A filmstrip or storyboard can mount
 * dozens of frame thumbnails at once; running them all in parallel saturates the connection
 * and the browser's per-origin sockets, so the frame the operator is looking at loads last.
 */
export interface FetchLimiter {
  /**
   * Run `task` once a slot is free. Aborting `signal` while the task is still queued removes
   * it and rejects with an `AbortError` without ever starting it; once the task has started the
   * signal is the task's own concern. The slot is released when the task settles.
   */
  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  readonly active: number;
  readonly queued: number;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The request was aborted.", "AbortError");
}

export function createFetchLimiter(maxConcurrent: number): FetchLimiter {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new Error("createFetchLimiter requires a positive integer concurrency.");
  }
  let active = 0;
  const queue: Array<() => void> = [];

  const release = () => {
    active -= 1;
    queue.shift()?.();
  };

  return {
    run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) return Promise.reject(abortError(signal));
      return new Promise<T>((resolve, reject) => {
        let onAbort: (() => void) | undefined;
        const start = () => {
          if (signal && onAbort) signal.removeEventListener("abort", onAbort);
          active += 1;
          let running: Promise<T>;
          try {
            running = task();
          } catch (error) {
            release();
            reject(error);
            return;
          }
          running.then(
            (value) => {
              release();
              resolve(value);
            },
            (error: unknown) => {
              release();
              reject(error);
            },
          );
        };
        if (active < maxConcurrent) {
          start();
          return;
        }
        if (signal) {
          onAbort = () => {
            const index = queue.indexOf(start);
            if (index >= 0) queue.splice(index, 1);
            reject(abortError(signal));
          };
          signal.addEventListener("abort", onAbort, { once: true });
        }
        queue.push(start);
      });
    },
    get active() {
      return active;
    },
    get queued() {
      return queue.length;
    },
  };
}

/** Shared by every frame/thumbnail fetch in the app. */
export const MAX_CONCURRENT_FRAME_FETCHES = 4;
export const frameFetchLimiter = createFetchLimiter(MAX_CONCURRENT_FRAME_FETCHES);
