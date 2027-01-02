import { isChunkLoadError, type ChunkRecoveryDecision } from "./chunk-recovery";

/** Reports a failure unless the page is about to reload because of it, or had no connection. */
export async function captureIfUnrecovered(
  cause: unknown,
  recover: (cause: unknown) => Promise<ChunkRecoveryDecision>,
  capture: (cause: unknown) => void,
): Promise<void> {
  if (!isChunkLoadError(cause)) {
    capture(cause);
    return;
  }
  try {
    const decision = await recover(cause);
    if (decision.kind === "reloaded") return;
    if (decision.kind === "manual" && decision.reason === "offline") return;
  } catch {
    // A failed recovery check still needs the original error report.
  }
  capture(cause);
}
