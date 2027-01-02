/**
 * Machine-readable error category on {@link OpenPostError.code}.
 */
export type OpenPostErrorCode =
  | "missing_config"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "validation"
  | "rate_limited"
  | "server"
  | "operation_failed"
  | "ambiguous"
  | "timeout"
  | "network";

/**
 * Fields accepted when constructing an {@link OpenPostError}.
 */
export interface OpenPostErrorOptions {
  status?: number | undefined;
  code?: OpenPostErrorCode | undefined;
  details?: unknown;
  retryAfterMs?: number | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function firstString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return "";
}

/**
 * Extracts a human message from an API error body (`detail`, `message`, `error`, or `title`), else returns `fallback`.
 */
export function errorMessageFromBody(body: unknown, fallback: string): string {
  if (typeof body === "string") return body.slice(0, 300) || fallback;
  if (isRecord(body)) {
    const message = firstString(body, ["detail", "message", "error", "title"]);
    if (message !== "") return message;
  }
  return fallback;
}

/** Problems of another service that can pass without anyone doing something. */
const passingProblems = new Set(["provider_unreachable", "provider_failing"]);

/**
 * Maps an HTTP status to an {@link OpenPostErrorCode}. 400 and 422 map to `validation`, and a plan without room (402) maps to `forbidden`. For 424, another service, an outage maps to `server` and a refusal to `operation_failed`. Unmapped statuses map to `network`.
 */
export function inferCode(status: number | undefined, body: unknown): OpenPostErrorCode {
  if (status === 401) return "unauthorized";
  if (status === 402 || status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 400 || status === 422) return "validation";
  if (status === 424) {
    const problem = isRecord(body) ? body["code"] : undefined;
    return typeof problem === "string" && passingProblems.has(problem)
      ? "server"
      : "operation_failed";
  }
  if (status === 429) return "rate_limited";
  if (status === 501) return "operation_failed";
  if (status !== undefined && status >= 500) return "server";
  return "network";
}

/**
 * Parses a `Retry-After` delay or HTTP date into milliseconds, capped at 60 seconds. Returns `undefined` when absent or invalid.
 */
export function retryAfterMsFromHeaders(headers: Headers): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter === null) return undefined;
  if (/^\d+$/.test(retryAfter)) return Math.min(Number(retryAfter), 60) * 1000;
  // Date.parse also accepts malformed numeric delays such as "-1" as dates.
  if (!/^[a-z]{3,9}[ ,]/i.test(retryAfter)) return undefined;
  const date = Date.parse(retryAfter);
  return Number.isFinite(date) ? Math.min(60_000, Math.max(0, date - Date.now())) : undefined;
}

/**
 * What to do after an error: `never`, `after-delay`, `after-reconnect`, or `reconcile-first`.
 * `reconcile-first` means the request may have run, so read saved state before retrying.
 * @see {@link https://openpo.st/docs/automate/sdk/reliability#handle-typed-errors}
 */
export type OpenPostRetryDisposition =
  | "never"
  | "after-delay"
  | "after-reconnect"
  | "reconcile-first";

/**
 * Maps an error code to its retry disposition. The mapping uses the code only, not the request method. For a write, `timeout` and `network` still return `after-delay`, but the write may already have run: read the saved state first and write again only if the change is missing.
 */
export function dispositionFor(code: OpenPostErrorCode): OpenPostRetryDisposition {
  switch (code) {
    case "rate_limited":
    case "server":
    case "timeout":
    case "network":
      return "after-delay";
    case "unauthorized":
      return "after-reconnect";
    case "ambiguous":
      return "reconcile-first";
    case "missing_config":
    case "forbidden":
    case "not_found":
    case "conflict":
    case "validation":
    case "operation_failed":
      return "never";
  }
}

/**
 * Error thrown by every SDK call. Switch on `code` and `disposition`, not the message.
 * @example
 * try {
 *   await openpost.posts.schedule(id, revision);
 * } catch (error) {
 *   if (error instanceof OpenPostError && error.code === "conflict") {
 *     // Re-read the post and reconcile its revision before retrying.
 *   }
 *   throw error;
 * }
 * @see {@link https://openpo.st/docs/automate/sdk/reliability#handle-typed-errors}
 */
export class OpenPostError extends Error {
  /** HTTP status, when the error came from a response. */
  readonly status: number | undefined;
  /** Error category. Inferred from `status` when not given. */
  readonly code: OpenPostErrorCode;
  /** Parsed response body or extra context, when available. */
  readonly details: unknown;
  /** Server-requested wait in milliseconds, set on rate limits. */
  readonly retryAfterMs: number | undefined;

  constructor(message: string, options: OpenPostErrorOptions = {}) {
    super(message);
    this.name = "OpenPostError";
    this.status = options.status;
    this.code = options.code ?? inferCode(options.status, options.details);
    this.details = options.details;
    this.retryAfterMs = options.retryAfterMs;
  }

  /**
   * True for `rate_limited`, `server`, `timeout`, and `network`. A true value does not make a write safe to replay, and neither does `disposition`: after a lost write response, read the saved state first and write again only if the change is missing.
   */
  get retryable(): boolean {
    return (
      this.code === "rate_limited" ||
      this.code === "server" ||
      this.code === "timeout" ||
      this.code === "network"
    );
  }

  /** Stable API problem code, when a server supplied one. The SDK category stays in `code`. */
  get problemCode(): string | undefined {
    if (this.status === undefined || !isRecord(this.details)) return undefined;
    const value = this.details["code"];
    return typeof value === "string" && value ? value : undefined;
  }

  /** Retry guidance derived from `code`. */
  get disposition(): OpenPostRetryDisposition {
    return dispositionFor(this.code);
  }

  /** Serializable form for logs and job output. */
  toJSON(): {
    name: string;
    message: string;
    code: OpenPostErrorCode;
    problemCode: string | undefined;
    status: number | undefined;
    retryAfterMs: number | undefined;
    disposition: OpenPostRetryDisposition;
    details: unknown;
  } {
    return {
      name: this.name,
      message: this.message,
      code: this.code,
      problemCode: this.problemCode,
      status: this.status,
      retryAfterMs: this.retryAfterMs,
      disposition: this.disposition,
      details: this.details,
    };
  }
}
