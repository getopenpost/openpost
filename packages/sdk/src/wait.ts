import { OpenPostError } from "./errors.js";
import type { WaitOptions } from "./types.js";

/** Polling bounds with defaults applied. */
export interface ResolvedWait {
  timeoutMs: number;
  intervalMs: number;
}

/**
 * Applies defaults (120000 ms timeout, 3000 ms interval) to wait options.
 * @throws OpenPostError with code `validation` for a negative or non-finite timeout, or a non-positive or non-finite interval.
 */
export function resolveWaitOptions(options: WaitOptions = {}): ResolvedWait {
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
