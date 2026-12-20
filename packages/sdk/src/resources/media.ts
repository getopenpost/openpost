import { HttpClient } from "../client.js";
import { OpenPostError, retryAfterMsFromHeaders } from "../errors.js";
import { validatePage } from "../pagination.js";
import type {
  ListMediaQuery,
  MediaPage,
  MediaUploadResult,
  PrepareMediaImageInput,
  PreparedMediaImage,
} from "../types.js";

/** Origin of an uploaded media item. Use the default `upload` for your own files. */
export type MediaSource =
  | "upload"
  | "media_copy"
  | "camera"
  | "image_editor_export"
  | "image_editor_edit"
  | "background_removal"
  | "stock_import"
  | "meme_generator"
  | "video_editor_source"
  | "video_editor_export";

/** Kind of media asset. Use the default `library` for post media. */
export type MediaAssetKind =
  | "library"
  | "brand_asset"
  | "brand_font"
  | "design_preview"
  | "template_preview"
  | "project_asset";

/** Input for `media.upload`. */
export interface UploadMediaInput {
  workspaceId: string;
  /** File bytes. */
  file: Uint8Array | ArrayBuffer | Blob;
  filename: string;
  /** MIME type, such as `image/png`. */
  mimeType: string;
  /** Alt text for the media. */
  altText?: string;
  source?: MediaSource;
  assetKind?: MediaAssetKind;
  retentionClass?: "library" | "temporary";
  tagId?: string;
  parentMediaId?: string;
  designDocumentId?: string;
  designPageId?: string;
  projectAssetId?: string;
  /** SHA-256 of the file, if known. */
  clientSha256?: string;
  /** Cancels the upload. Large uploads abort their storage session before rejecting. */
  signal?: AbortSignal;
  /** Called with the fraction (0 to 1) of bytes uploaded. Reported per completed part of a multipart upload. */
  onProgress?: (fraction: number) => void;
}

interface MultipartTarget {
  part_size: number;
  part_count: number;
  parts_url: string;
  abort_url: string;
  max_parts_per_request: number;
}

interface SignedPart {
  part_number: number;
  method: string;
  url: string;
  headers: Record<string, string>;
}

interface UploadSession {
  media_id: string;
  deduped: boolean;
  complete_url: string;
  upload: {
    method: string;
    url: string;
    headers: Record<string, string>;
    mode: "single" | "multipart";
    multipart?: MultipartTarget;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// parseUploadSession enforces the upload-session response contract before
// any field is dereferenced: an empty or malformed payload becomes a typed
// SDK error instead of a TypeError deep in the upload flow.
function parseUploadSession(payload: unknown): UploadSession {
  const problem = "Media upload session response did not match the API contract.";
  if (!isRecord(payload))
    throw new OpenPostError(problem, { code: "validation", details: payload });
  const upload = payload["upload"];
  const valid =
    typeof payload["media_id"] === "string" &&
    typeof payload["deduped"] === "boolean" &&
    typeof payload["complete_url"] === "string" &&
    isRecord(upload) &&
    typeof upload["method"] === "string" &&
    typeof upload["url"] === "string";
  if (!valid) throw new OpenPostError(problem, { code: "validation", details: payload });
  const headers = isRecord(upload["headers"]) ? upload["headers"] : {};
  const mode = upload["mode"] === "multipart" ? "multipart" : "single";
  let multipart: MultipartTarget | undefined;
  if (mode === "multipart") {
    const mp = upload["multipart"];
    const positive = (value: unknown): value is number =>
      typeof value === "number" && Number.isInteger(value) && value > 0;
    if (
      !isRecord(mp) ||
      !positive(mp["part_size"]) ||
      !positive(mp["part_count"]) ||
      !positive(mp["max_parts_per_request"]) ||
      typeof mp["parts_url"] !== "string" ||
      typeof mp["abort_url"] !== "string"
    ) {
      throw new OpenPostError(problem, { code: "validation", details: payload });
    }
    multipart = {
      part_size: mp["part_size"],
      part_count: mp["part_count"],
      parts_url: mp["parts_url"],
      abort_url: mp["abort_url"],
      max_parts_per_request: mp["max_parts_per_request"],
    };
  }
  return {
    media_id: payload["media_id"] as string,
    deduped: payload["deduped"] as boolean,
    complete_url: payload["complete_url"] as string,
    upload: {
      method: upload["method"] as string,
      url: upload["url"] as string,
      headers: Object.fromEntries(
        Object.entries(headers).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
      mode,
      ...(multipart ? { multipart } : {}),
    },
  };
}

const PART_CONCURRENCY = 4;
const PART_RETRIES = 3;

/** First retry delay for a failed part; doubles per retry. */
const PART_RETRY_DELAY_MS = 500;

function sliceBody(
  file: Uint8Array | ArrayBuffer | Blob,
  start: number,
  end: number,
): Uint8Array | ArrayBuffer | Blob {
  if (file instanceof Blob) return file.slice(start, end);
  if (file instanceof Uint8Array) return file.subarray(start, end);
  return file.slice(start, end);
}

function retryablePartError(error: unknown): boolean {
  if (!(error instanceof OpenPostError)) return false;
  if (error.code === "network" || error.code === "timeout") return true;
  const status = error.status;
  return status === 408 || status === 429 || (status !== undefined && status >= 500);
}

// The server answers 202 while a background job verifies a large upload.
const COMPLETE_PENDING_TIMEOUT_MS = 20 * 60 * 1000;
const COMPLETE_PENDING_DEFAULT_DELAY_MS = 2000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Media library. See {@link https://openpo.st/docs/automate/sdk/posts#upload-and-attach-media}.
 */
export class Media {
  constructor(private readonly http: HttpClient) {}

  /** Lists the workspace's media library items. */
  async list(workspaceId: string, options: number | ListMediaQuery = {}): Promise<MediaPage> {
    const query = typeof options === "number" ? { limit: options } : options;
    validatePage(query);
    const page = (await this.http.get("/api/v1/media", {
      query: { ...query, workspace_id: workspaceId },
    })) as MediaPage;
    return { media: page.media ?? [], total: page.total ?? 0 };
  }

  /** Creates a separate derivative. Attach its returned ID explicitly. */
  async prepareImage(id: string, input: PrepareMediaImageInput): Promise<PreparedMediaImage> {
    return (await this.http.post(
      `/api/v1/media/${encodeURIComponent(id)}/prepare-image`,
      input,
    )) as PreparedMediaImage;
  }

  /** Removes a media item that is no longer used. */
  async remove(id: string): Promise<void> {
    await this.http.delete(`/api/v1/media/${encodeURIComponent(id)}`);
  }

  /**
   * Uploads a file: reserves the media row, sends the bytes to storage, then completes it. The bearer token is never sent to an external storage origin. Workspace quotas and file validation still apply afterward.
   * @returns The media; attach `id` as `media_id` when creating a post.
   * @throws OpenPostError with code `missing_config` for a cleartext HTTP or cross-origin credentialed target, or `network`, `timeout`, or a status-derived code when the upload fails.
   * @example
   * const asset = await openpost.media.upload({
   *   workspaceId: openpost.workspaceId(),
   *   file: bytes,
   *   filename: "cover.png",
   *   mimeType: "image/png",
   *   altText: "Product import screen",
   * });
   * const draft = await openpost.posts.create({
   *   // ...
   *   media: [{ media_id: asset.id }],
   * });
   * @see {@link https://openpo.st/docs/automate/sdk/posts#upload-and-attach-media}
   */
  async upload(input: UploadMediaInput): Promise<MediaUploadResult> {
    const size = HttpClient.sizeOf(input.file);
    const sessionPayload = await this.http.post("/api/v1/media/upload-session", {
      workspace_id: input.workspaceId,
      filename: input.filename,
      mime_type: input.mimeType,
      size,
      source: input.source ?? "upload",
      asset_kind: input.assetKind ?? "library",
      retention_class: input.retentionClass ?? "library",
      ...(input.altText ? { alt_text: input.altText } : {}),
      ...(input.tagId ? { tag_id: input.tagId } : {}),
      ...(input.parentMediaId ? { parent_media_id: input.parentMediaId } : {}),
      ...(input.designDocumentId ? { design_document_id: input.designDocumentId } : {}),
      ...(input.designPageId ? { design_page_id: input.designPageId } : {}),
      ...(input.projectAssetId ? { project_asset_id: input.projectAssetId } : {}),
      ...(input.clientSha256 ? { client_sha256: input.clientSha256 } : {}),
      accept_multipart: true,
    });
    const session = parseUploadSession(sessionPayload);

    if (session.deduped) {
      return {
        id: session.media_id,
        mime_type: input.mimeType,
        url: `/media/${session.media_id}`,
        size,
        deduped: true,
        alt_text: input.altText ?? "",
        original_filename: input.filename,
      };
    }

    if (session.upload.mode === "multipart" && session.upload.multipart) {
      await this.uploadMultipart(input, session.upload.multipart, size);
      return this.complete(session.complete_url, input.workspaceId, input.signal);
    }

    input.signal?.throwIfAborted();
    const target = session.upload.url;
    const external = target.startsWith("http");
    await this.http.putBytes(external ? target : this.http.buildUrl(target), input.file, {
      method: session.upload.method || "PUT",
      headers: session.upload.headers ?? {},
      mimeType: input.mimeType,
      // Relative targets are OpenPost API routes behind bearer auth;
      // absolute targets are presigned storage URLs that must not see it.
      auth: !external,
      ...(input.signal ? { signal: input.signal } : {}),
    });

    return this.complete(session.complete_url, input.workspaceId, input.signal);
  }

  // Completes an upload, calling again after Retry-After while the server is
  // still verifying a large file. complete_url arrives as an API path.
  private async complete(
    completeUrl: string,
    workspaceId: string,
    signal?: AbortSignal,
  ): Promise<MediaUploadResult> {
    const deadline = Date.now() + COMPLETE_PENDING_TIMEOUT_MS;
    for (;;) {
      signal?.throwIfAborted();
      const response = await this.http.postForResponse(completeUrl, {
        workspace_id: workspaceId,
        accept_pending: true,
      });
      if (response.status !== 202) return response.body as MediaUploadResult;
      if (Date.now() >= deadline) {
        throw new OpenPostError("The upload is still being verified. Try again in a few minutes.", {
          status: 202,
          code: "timeout",
        });
      }
      await sleep(
        retryAfterMsFromHeaders(response.headers) ?? COMPLETE_PENDING_DEFAULT_DELAY_MS,
        signal,
      );
    }
  }

  // Uploads every part with bounded concurrency. Any failure or cancellation
  // aborts in-flight parts, then best-effort aborts the storage session.
  private async uploadMultipart(
    input: UploadMediaInput,
    mp: MultipartTarget,
    size: number,
  ): Promise<void> {
    const internal = new AbortController();
    const onOuter = () => internal.abort(input.signal?.reason);
    if (input.signal?.aborted) internal.abort(input.signal.reason);
    else input.signal?.addEventListener("abort", onOuter, { once: true });
    const signal = internal.signal;

    const signed = new Map<number, Promise<SignedPart>>();
    const signBatch = (numbers: number[]): void => {
      const request = (async () => {
        const response = (await this.http.post(mp.parts_url, {
          workspace_id: input.workspaceId,
          part_numbers: numbers,
        })) as { parts?: SignedPart[] };
        return new Map((response.parts ?? []).map((part) => [part.part_number, part]));
      })();
      for (const n of numbers) {
        const promise = request.then((parts) => {
          const part = parts.get(n);
          if (!part) {
            throw new OpenPostError(`Media upload part ${n} was not signed.`, {
              code: "validation",
            });
          }
          return part;
        });
        // A failed signing is forgotten so the next attempt signs again; this
        // also marks the promise handled for parts nobody awaits.
        promise.catch(() => {
          if (signed.get(n) === promise) signed.delete(n);
        });
        signed.set(n, promise);
      }
    };
    const signPart = (n: number, refresh: boolean): Promise<SignedPart> => {
      if (refresh) signBatch([n]);
      else if (!signed.has(n)) {
        const numbers: number[] = [];
        for (let i = n; i < n + mp.max_parts_per_request && i <= mp.part_count; i++) {
          if (!signed.has(i)) numbers.push(i);
        }
        signBatch(numbers);
      }
      return signed.get(n) as Promise<SignedPart>;
    };

    let sent = 0;
    const uploadPart = async (n: number): Promise<void> => {
      const start = (n - 1) * mp.part_size;
      const end = Math.min(start + mp.part_size, size);
      let refresh = false;
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        try {
          const part = await signPart(n, refresh);
          refresh = false;
          await this.http.putBytes(part.url, sliceBody(input.file, start, end), {
            method: part.method || "PUT",
            headers: part.headers ?? {},
            auth: false,
            signal,
          });
          sent += end - start;
          input.onProgress?.(size === 0 ? 1 : sent / size);
          return;
        } catch (error) {
          signal.throwIfAborted();
          const expired = error instanceof OpenPostError && error.status === 403;
          if (attempt >= PART_RETRIES || !(expired || retryablePartError(error))) throw error;
          if (expired) refresh = true;
          else await sleep(PART_RETRY_DELAY_MS * 2 ** attempt, signal);
        }
      }
    };

    try {
      let next = 1;
      const worker = async (): Promise<void> => {
        while (next <= mp.part_count) {
          signal.throwIfAborted();
          await uploadPart(next++);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(PART_CONCURRENCY, mp.part_count) }, () =>
          worker().catch((error: unknown) => {
            internal.abort(error);
            throw error;
          }),
        ),
      );
    } catch (error) {
      // Report the first failure, not the abort it caused in sibling parts.
      try {
        await this.http.post(mp.abort_url, { workspace_id: input.workspaceId });
      } catch {
        // Best effort: the server also expires unfinished sessions.
      }
      throw input.signal?.aborted ? input.signal.reason : error;
    } finally {
      input.signal?.removeEventListener("abort", onOuter);
    }
  }

  /** Returns where a media item is used. */
  async usage(id: string): Promise<unknown> {
    return await this.http.get(`/api/v1/media/${encodeURIComponent(id)}/usage`);
  }
}
