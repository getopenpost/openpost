import type { IExecuteFunctions, IHttpRequestOptions, IN8nHttpFullResponse } from "n8n-workflow";
import { sleep } from "n8n-workflow";

import { shouldRetryOpenPost } from "../actions/mapper";
import { errorResponse, type OpenPostFullResponse, toOpenPostNodeError } from "../errors";

const credentialsType = "openPostApi";

export async function openPostApiRequest(
  context: IExecuteFunctions,
  options: IHttpRequestOptions,
  retry: { idempotency: string; maxAttempts?: number } = { idempotency: "none" },
): Promise<IN8nHttpFullResponse> {
  const signal = context.getExecutionCancelSignal?.();
  const maxAttempts =
    retry.maxAttempts && Number.isSafeInteger(retry.maxAttempts) ? retry.maxAttempts : 3;
  const request = signal ? { ...options, abortSignal: signal } : options;
  const idempotency =
    retry.idempotency === "required" && !options.headers?.["Idempotency-Key"]
      ? "none"
      : retry.idempotency;
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await context.helpers.httpRequestWithAuthentication.call(
        context,
        credentialsType,
        request,
      );
    } catch (error) {
      signal?.throwIfAborted();
      const response = errorResponse(error);
      if (
        attempt >= maxAttempts ||
        !shouldRetryOpenPost({
          method: options.method ?? "GET",
          statusCode: response?.statusCode ?? response?.status,
          error,
          idempotency,
        })
      ) {
        throw toOpenPostNodeError(context.getNode(), error);
      }
      await sleep(retryDelayMs(response?.headers, attempt), signal);
    }
  }
}

function retryDelayMs(headers: OpenPostFullResponse["headers"], attempt: number): number {
  const entry = Object.entries(headers ?? {}).find(
    ([key]) => key.toLowerCase() === "retry-after",
  )?.[1];
  const value = String((Array.isArray(entry) ? entry[0] : entry) ?? "").trim();
  if (/^\d+$/.test(value)) return Math.min(Number(value), 60) * 1000;
  if (/^[a-z]{3,9}[ ,]/i.test(value)) {
    const date = Date.parse(value);
    if (Number.isFinite(date)) return Math.min(60_000, Math.max(0, date - Date.now()));
  }
  return Math.min(250 * 2 ** (attempt - 1), 2000);
}
