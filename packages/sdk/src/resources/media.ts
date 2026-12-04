import { HttpClient } from "../client.js";
import { OpenPostError } from "../errors.js";
import type {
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
}

interface UploadSession {
  media_id: string;
  deduped: boolean;
  complete_url: string;
  upload: {
    method: string;
    url: string;
    headers: Record<string, string>;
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
    },
  };
}

/**
 * Media library. See {@link https://openpo.st/docs/automate/sdk/posts#upload-and-attach-media}.
 */
export class Media {
  constructor(private readonly http: HttpClient) {}

  /** Lists the workspace's media library items. */
  async list(workspaceId: string, limit?: number): Promise<MediaPage> {
    const page = (await this.http.get("/api/v1/media", {
      query: { workspace_id: workspaceId, limit },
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

    const target = session.upload.url;
    const external = target.startsWith("http");
    await this.http.putBytes(external ? target : this.http.buildUrl(target), input.file, {
      method: session.upload.method || "PUT",
      headers: session.upload.headers ?? {},
      mimeType: input.mimeType,
      // Relative targets are OpenPost API routes behind bearer auth;
      // absolute targets are presigned storage URLs that must not see it.
      auth: !external,
    });

    // complete_url arrives as an API path; post() prefixes the base URL and
    // HttpClient.buildUrl also passes absolute storage URLs through untouched.
    return (await this.http.post(session.complete_url, {
      workspace_id: input.workspaceId,
    })) as MediaUploadResult;
  }

  /** Returns where a media item is used. */
  async usage(id: string): Promise<unknown> {
    return await this.http.get(`/api/v1/media/${encodeURIComponent(id)}/usage`);
  }
}
