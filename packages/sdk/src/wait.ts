import { sleep } from "./sleep.js";
import { OpenPostError } from "./errors.js";
import type { Job, Post, WaitOptions } from "./types.js";

/** Polling bounds with defaults applied. */
interface ResolvedWait {
  timeoutMs: number;
  intervalMs: number;
}

/**
 * Applies defaults (120000 ms timeout, 3000 ms interval) to wait options.
 * @throws OpenPostError with code `validation` for a negative or non-finite timeout, or a non-positive or non-finite interval.
 */
function resolveWaitOptions(options: WaitOptions = {}): ResolvedWait {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const intervalMs = options.intervalMs ?? 3_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new OpenPostError(`Invalid wait timeoutMs: ${String(options.timeoutMs)}`, {
      code: "validation",
    });
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new OpenPostError(`Invalid wait intervalMs: ${String(options.intervalMs)}`, {
      code: "validation",
    });
  }
  return { timeoutMs, intervalMs };
}

async function poll<T extends { status: string }>(
  subject: string,
  read: (signal: AbortSignal) => Promise<T>,
  succeeded: string,
  options: WaitOptions,
): Promise<T> {
  const { timeoutMs, intervalMs } = resolveWaitOptions(options);
  const deadline = Date.now() + timeoutMs;
  const controller = new AbortController();
  const cancel = () => controller.abort(options.signal?.reason);
  options.signal?.throwIfAborted();
  options.signal?.addEventListener("abort", cancel, { once: true });
  let current: T | undefined;
  const expire = () =>
    controller.abort(
      new OpenPostError(
        `Timed out waiting for ${subject}${current ? " (still " + current.status + ")" : ""}`,
        { code: "timeout", details: current ? { status: current.status } : undefined },
      ),
    );
  // A zero timeout still permits one status check.
  const timer =
    timeoutMs > 0 && timeoutMs <= 2_147_483_647 ? setTimeout(expire, timeoutMs) : undefined;
  try {
    for (;;) {
      current = await read(controller.signal);
      controller.signal.throwIfAborted();
      if (!current || !current.status) {
        throw new OpenPostError("Missing status in the response.", { code: "validation" });
      }
      if (current.status === succeeded || current.status === "failed") return current;
      const remaining = deadline - Date.now();
      if (remaining <= 0) expire();
      await sleep(Math.min(intervalMs, remaining, 2_147_483_647), controller.signal);
      if (Date.now() >= deadline) expire();
      controller.signal.throwIfAborted();
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}

export function waitForPost(
  id: string,
  read: (signal: AbortSignal) => Promise<Post>,
  options: WaitOptions,
) {
  return poll(`post ${id}`, read, "published", options);
}

export async function waitForJob(
  id: string,
  read: (signal: AbortSignal) => Promise<Job>,
  options: WaitOptions,
) {
  const job = await poll(`job ${id}`, read, "completed", options);
  if (job.status === "failed") {
    throw new OpenPostError(`Job ${id} failed${job.last_error ? `: ${job.last_error}` : ""}`, {
      code: "operation_failed",
      details: job,
    });
  }
  return job;
}
