import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from "n8n-workflow";

import { openPostApiRequest } from "../transport/openPostApiRequest";
import { openPostApiUrl } from "../transport/url";

export type BinaryUploadInput = {
  baseUrl: string;
  itemIndex: number;
  executionId: string;
  workspaceId: string;
  binaryPropertyName: string;
  fileName?: string;
  mimeType?: string;
  altText?: string;
  retentionClass?: string;
  assetKind?: string;
  idempotencyKey: string;
};

export async function uploadBinaryMedia(
  context: IExecuteFunctions,
  input: BinaryUploadInput,
): Promise<unknown> {
  const item = context.getInputData()[input.itemIndex];
  const binary = item.binary?.[input.binaryPropertyName];
  if (!binary)
    throw new Error(`Input item has no binary property named ${input.binaryPropertyName}.`);

  const buffer = await context.helpers.getBinaryDataBuffer(
    input.itemIndex,
    input.binaryPropertyName,
  );
  const filename = input.fileName || binary.fileName || "openpost-upload";
  const mimeType = input.mimeType || binary.mimeType || "application/octet-stream";
  const sessionBody: IDataObject = {
    workspace_id: input.workspaceId,
    filename,
    mime_type: mimeType,
    size: buffer.length,
    source: "upload",
    asset_kind: input.assetKind || "library",
    retention_class: input.retentionClass || "library",
  };
  if (input.altText) sessionBody.alt_text = input.altText;

  const session = await openPostApiRequest(
    context,
    {
      method: "POST",
      url: openPostApiUrl(input.baseUrl, "/media/upload-session"),
      headers: {
        Accept: "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      body: sessionBody,
      json: true,
      returnFullResponse: true,
    },
    { idempotency: "required" },
  );

  const sessionBodyResult = session.body as MediaUploadSession;
  if (sessionBodyResult.deduped) return sessionBodyResult;

  const upload = sessionBodyResult.upload;
  if (!upload?.url) throw new Error("OpenPost did not return an upload target.");

  const apiOrigin = new URL(input.baseUrl).origin;
  const completeUrl = completionUrl(sessionBodyResult, input.baseUrl, apiOrigin);
  const signal = context.getExecutionCancelSignal?.();
  signal?.throwIfAborted();

  // Local storage returns a path on the OpenPost origin, which needs the API
  // token; storage presigned URLs are absolute and must not receive it.
  const uploadUrl = new URL(upload.url, apiOrigin);
  const uploadsToOpenPost = uploadUrl.origin === apiOrigin;
  const uploadOptions: IHttpRequestOptions = {
    method: (upload.method || "PUT") as IHttpRequestOptions["method"],
    url: uploadsToOpenPost ? uploadUrl.href : upload.url,
    headers: upload.headers ?? {},
    body: buffer,
    returnFullResponse: true,
    json: false,
    sendCredentialsOnCrossOriginRedirect: false,
    abortSignal: signal,
  };
  if (uploadsToOpenPost) await openPostApiRequest(context, uploadOptions);
  else await context.helpers.httpRequest(uploadOptions);

  const complete = await openPostApiRequest(
    context,
    {
      method: "POST",
      url: completeUrl,
      headers: {
        Accept: "application/json",
      },
      body: { workspace_id: input.workspaceId },
      json: true,
      returnFullResponse: true,
    },
    { idempotency: "natural" },
  );
  return complete.body;
}

type MediaUploadSession = {
  media_id: string;
  complete_url: string;
  deduped: boolean;
  upload: {
    method: string;
    url: string;
    headers: IDataObject;
  };
};

function completionUrl(
  sessionBodyResult: MediaUploadSession,
  baseUrl: string,
  apiOrigin: string,
): string {
  const completePath =
    sessionBodyResult.complete_url ||
    `/media/upload-session/${encodeURIComponent(sessionBodyResult.media_id)}/complete`;
  const completeUrl = completePath.startsWith("http")
    ? completePath
    : openPostApiUrl(baseUrl, completePath.replace(/^\/api\/v1/, ""));
  const parsedCompleteUrl = new URL(completeUrl);
  if (
    parsedCompleteUrl.origin !== apiOrigin ||
    parsedCompleteUrl.username ||
    parsedCompleteUrl.password ||
    !parsedCompleteUrl.pathname.startsWith("/api/v1/media/upload-session/") ||
    !parsedCompleteUrl.pathname.endsWith("/complete") ||
    parsedCompleteUrl.search ||
    parsedCompleteUrl.hash
  ) {
    throw new Error("OpenPost returned an invalid upload completion URL.");
  }

  return completeUrl;
}
