import type { INode } from "n8n-workflow";
import { NodeApiError, NodeOperationError } from "n8n-workflow";

export type OpenPostFullResponse = {
  body?: unknown;
  data?: unknown;
  status?: number;
  headers?: Record<string, unknown>;
  statusCode?: number;
  statusMessage?: string;
};

export function requestIdFromHeaders(headers: Record<string, unknown> | undefined): string {
  if (!headers) return "";
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "x-request-id")
      return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
  }
  return "";
}

export function formatOpenPostError(error: unknown): string {
  const response = errorResponse(error);
  const body = response?.body ?? response?.data;
  const requestId = requestIdFromHeaders(response?.headers);
  const code = response?.statusCode ?? response?.status;
  const status = code ? `HTTP ${code}` : "OpenPost request failed";
  const detail =
    parseResponseMessage(body) ||
    (error instanceof Error ? error.message : typeof error === "string" ? error : "");
  const message = detail ? `${status}: ${detail}` : status;
  return requestId ? `${message} (X-Request-ID: ${requestId})` : message;
}

function parseResponseMessage(body: unknown): string {
  if (typeof body === "string") return body.trim().slice(0, 300);
  if (!body || typeof body !== "object") return "";
  if ("detail" in body && typeof body.detail === "string" && body.detail) return body.detail;
  if ("title" in body && typeof body.title === "string") return body.title;
  return "";
}

export function toOpenPostNodeError(
  node: INode,
  error: unknown,
): NodeApiError | NodeOperationError {
  if (error instanceof NodeApiError || error instanceof NodeOperationError) return error;
  const response = errorResponse(error);
  if (response) {
    return new NodeApiError(node, response as never, { message: formatOpenPostError(error) });
  }
  return new NodeOperationError(node, formatOpenPostError(error));
}

export function errorResponse(error: unknown): OpenPostFullResponse | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as {
    response?: OpenPostFullResponse;
    cause?: { response?: OpenPostFullResponse };
  };
  return candidate.response ?? candidate.cause?.response;
}
