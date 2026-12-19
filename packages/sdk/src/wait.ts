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
  read: () => Promise<T>,
  succeeded: string,
  options: WaitOptions,
): Promise<T> {
  const { timeoutMs, intervalMs } = resolveWaitOptions(options);
  const deadline = Date.now() + timeoutMs;
  // A zero timeout still permits one status check.
  let current = await read();
  while (current.status !== succeeded && current.status !== "failed") {
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(intervalMs, remaining)));
    }
    if (Date.now() >= deadline) {
      throw new OpenPostError(`Timed out waiting for ${subject} (still ${current.status})`, {
        code: "timeout",
        details: { status: current.status },
      });
    }
    current = await read();
  }
  return current;
}

export function waitForPost(id: string, read: () => Promise<Post>, options: WaitOptions) {
  return poll(`post ${id}`, read, "published", options);
}

export async function waitForJob(id: string, read: () => Promise<Job>, options: WaitOptions) {
  const job = await poll(`job ${id}`, read, "completed", options);
  if (job.status === "failed") {
    throw new OpenPostError(`Job ${id} failed${job.last_error ? `: ${job.last_error}` : ""}`, {
      code: "operation_failed",
      details: job,
    });
  }
  return job;
}
