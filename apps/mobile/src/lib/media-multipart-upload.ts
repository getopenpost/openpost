import { throwIfAborted } from "@openpost/query-catalog";
import type { Api } from "./api/client";
import { errorMessage } from "./api/client";

export type MultipartUploadPlan = {
  part_size: number;
  part_count: number;
  max_parts_per_request: number;
};

export type SignedPart = {
  part_number: number;
  method: string;
  url: string;
  headers: Record<string, string>;
  size: number;
};

type PartResponse = Pick<Response, "status">;
type PartFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: Uint8Array; signal?: AbortSignal },
) => Promise<PartResponse>;

export type MultipartUploadOptions = {
  client: Api;
  workspaceId: string;
  /** media_id of the upload session. */
  sessionId: string;
  fileUri: string;
  size: number;
  plan: MultipartUploadPlan;
  signal?: AbortSignal;
  /** Called with the fraction of bytes acknowledged by completed parts. */
  onProgress?: (fraction: number) => void;
  /** Test seams; defaults read through expo-file-system and PUT through expo/fetch. */
  readPart?: (uri: string, start: number, length: number) => Promise<Uint8Array>;
  putPart?: PartFetch;
  sleep?: (ms: number) => Promise<void>;
};

const CONCURRENCY = 2;
const MAX_RETRIES = 3;
const BACKOFF_MS = 500;
const DROPPED_HEADERS = new Set(["host", "content-length"]);

async function defaultReadPart(uri: string, start: number, length: number): Promise<Uint8Array> {
  const { File } = await import("expo-file-system");
  const handle = new File(uri).open();
  try {
    handle.offset = start;
    return handle.readBytes(length);
  } finally {
    handle.close();
  }
}

const defaultPutPart: PartFetch = async (url, init) => {
  const { fetch } = await import("expo/fetch");
  return (await fetch(url, init as never)) as unknown as PartResponse;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Upload a local file as signed multipart parts: bounded concurrency, lazy
 * batched signing, per-part retries, and a best-effort session abort on
 * cancellation or fatal failure. The original error is always rethrown.
 */
export async function uploadMultipartFile(options: MultipartUploadOptions): Promise<void> {
  const { client, workspaceId, sessionId, fileUri, size, plan, signal, onProgress } = options;
  const readPart = options.readPart ?? defaultReadPart;
  const putPart = options.putPart ?? defaultPutPart;
  const sleep = options.sleep ?? defaultSleep;
  const maxBatch = Math.max(1, plan.max_parts_per_request);

  const inflight = new AbortController();
  const onOuterAbort = () => inflight.abort(signal?.reason);
  if (signal?.aborted) onOuterAbort();
  signal?.addEventListener("abort", onOuterAbort, { once: true });

  const signed = new Map<number, Promise<SignedPart>>();
  const sign = (first: number, force: boolean): Promise<SignedPart> => {
    const existing = signed.get(first);
    if (existing && !force) return existing;
    const numbers = [first];
    if (!force) {
      for (let n = first + 1; n <= plan.part_count && numbers.length < maxBatch; n++) {
        if (!signed.has(n)) numbers.push(n);
      }
    }
    const request = client
      .POST("/media/upload-session/{id}/parts", {
        params: { path: { id: sessionId } },
        body: { workspace_id: workspaceId, part_numbers: numbers },
        signal: inflight.signal,
      })
      .then(async ({ data, error, response }) => {
        if (error || !data) {
          throw new Error(await errorMessage(response, "Could not sign upload parts", error));
        }
        const byNumber = new Map((data.parts ?? []).map((part) => [part.part_number, part]));
        return byNumber;
      });
    for (const n of numbers) {
      const part = request.then((byNumber) => {
        const found = byNumber.get(n);
        if (!found) throw new Error(`Upload part ${n} was not signed`);
        return found as SignedPart;
      });
      // Forget a failed signing so the next attempt signs the part again.
      part.catch(() => {
        if (signed.get(n) === part) signed.delete(n);
      });
      signed.set(n, part);
    }
    return signed.get(first)!;
  };

  let uploadedBytes = 0;
  const uploadPart = async (partNumber: number): Promise<void> => {
    const start = (partNumber - 1) * plan.part_size;
    const length = Math.min(plan.part_size, size - start);
    const bytes = await readPart(fileUri, start, length);
    if (bytes.byteLength !== length) {
      throw new Error(`Could not read upload part ${partNumber} from the local file`);
    }
    let resign = false;
    for (let attempt = 0; ; attempt++) {
      throwIfAborted(inflight.signal);
      const part = await sign(partNumber, resign);
      throwIfAborted(inflight.signal);
      resign = false;
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(part.headers ?? {})) {
        if (!DROPPED_HEADERS.has(name.toLowerCase())) headers[name] = value;
      }
      let failure: Error;
      let delay = true;
      try {
        const response = await putPart(part.url, {
          method: (part.method || "PUT").toUpperCase(),
          headers,
          body: bytes,
          signal: inflight.signal,
        });
        throwIfAborted(inflight.signal);
        if (response.status >= 200 && response.status < 300) {
          uploadedBytes += length;
          onProgress?.(uploadedBytes / size);
          return;
        }
        if (response.status === 403) {
          resign = true;
          delay = false;
        } else if (!retryableStatus(response.status)) {
          throw Object.assign(new Error(`Upload failed (${response.status})`), { fatal: true });
        }
        failure = new Error(`Upload failed (${response.status})`);
      } catch (error) {
        if (isAbort(error) || inflight.signal.aborted || (error as { fatal?: boolean }).fatal) {
          throw error;
        }
        failure = error instanceof Error ? error : new Error(String(error));
      }
      if (attempt >= MAX_RETRIES) throw failure;
      if (delay) await sleep(BACKOFF_MS * 2 ** attempt);
    }
  };

  let next = 1;
  const worker = async () => {
    while (next <= plan.part_count) {
      throwIfAborted(inflight.signal);
      await uploadPart(next++);
    }
  };

  try {
    let firstError: { error: unknown } | undefined;
    const workers = Array.from({ length: Math.min(CONCURRENCY, plan.part_count) }, () =>
      worker().catch((error) => {
        // Stop sibling workers; the first failure is the one rethrown.
        firstError ??= { error };
        inflight.abort(error);
      }),
    );
    await Promise.all(workers);
    if (firstError) throw firstError.error;
    throwIfAborted(signal);
  } catch (error) {
    await client
      .POST("/media/upload-session/{id}/abort", {
        params: { path: { id: sessionId } },
        body: { workspace_id: workspaceId },
      })
      .catch(() => undefined);
    throw error;
  } finally {
    signal?.removeEventListener("abort", onOuterAbort);
  }
}
