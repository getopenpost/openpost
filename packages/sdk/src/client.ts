import {
  OpenPostError,
  errorMessageFromBody,
  inferCode,
  retryAfterMsFromHeaders,
} from "./errors.js";
import { sleep } from "./sleep.js";
import { SDK_VERSION } from "./version.js";

/**
 * Connection options shared by the client. See {@link https://openpo.st/docs/automate/sdk#configure-the-client}.
 */
export interface OpenPostClientOptions {
  /**
   * OpenPost origin without `/api/v1`. Defaults to `OPENPOST_URL`, then `OPENPOST_INSTANCE`, then `https://app.openpo.st`.
   */
  baseUrl?: string;
  /** Developer token. Defaults to `OPENPOST_TOKEN`. */
  token?: string;
  /** Per-request timeout in milliseconds. Default 60000. */
  timeoutMs?: number;
  /** Custom `fetch` implementation. Defaults to the global one. */
  fetch?: typeof fetch;
  /**
   * Allow the bearer token over cleartext HTTP, for self-hosted instances on a trusted network. Default `false`.
   */
  allowInsecureHttp?: boolean;
}

/** Query parameter value. `undefined`, `null`, and empty strings are omitted from the URL. */
export type QueryValue = string | number | boolean | undefined | null;

/** Reuse the key only to retry creation with the same input. */
export interface CreateOptions {
  idempotencyKey?: string;
}

export function createHeaders({ idempotencyKey }: CreateOptions = {}): Record<string, string> {
  return idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {};
}

interface RequestOptions {
  /** Aborts the request, including any GET retry delay. */
  signal?: AbortSignal | undefined;
  method?: string;
  path?: string;
  url?: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
  headers?: Record<string, string>;
  // Storage upload targets may live on another host; those requests must not
  // carry the API bearer token.
  auth?: boolean;
  rawBody?: BodyInit;
  contentType?: string;
}

function env(name: string): string | undefined {
  try {
    const value = globalThis.process?.env?.[name];
    return value && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

function byteSize(body: Uint8Array | ArrayBuffer | Blob): number {
  if (body instanceof Blob) return body.size;
  return body.byteLength;
}

/**
 * Low-level authenticated HTTP client behind every resource. Prefer {@link OpenPost}.
 * Only retries one failed GET (429 or 5xx); writes are never retried.
 * @see {@link https://openpo.st/docs/automate/sdk/reliability}
 */
export class HttpClient {
  readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  private readonly allowInsecureHttp: boolean;

  /**
   * @param options Connection options. Missing values fall back to the `OPENPOST_*` environment variables.
   */
  constructor(options: OpenPostClientOptions = {}) {
    const baseUrl =
      options.baseUrl ?? env("OPENPOST_URL") ?? env("OPENPOST_INSTANCE") ?? "https://app.openpo.st";
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.token = options.token ?? env("OPENPOST_TOKEN");
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.allowInsecureHttp = options.allowInsecureHttp ?? false;
  }

  /**
   * Returns the configured token.
   * @throws OpenPostError with code `missing_config` when no token is set.
   */
  requireToken(): string {
    if (!this.token) {
      throw new OpenPostError(
        "Missing API token. Pass token or set OPENPOST_TOKEN (mint one under API tokens in OpenPost).",
        { code: "missing_config" },
      );
    }
    return this.token;
  }

  /**
   * Sends an authenticated GET to `path` and returns the parsed JSON body.
   * @throws OpenPostError on a non-2xx response, timeout, or network failure.
   */
  get(path: string, options: Omit<RequestOptions, "method" | "path"> = {}): Promise<unknown> {
    return this.request({ ...options, method: "GET", path });
  }

  /** GET with response headers for endpoints that return paging information. */
  async getForResponse(path: string, query: Record<string, QueryValue>) {
    const { response, parsed } = await this.send({
      method: "GET",
      path,
      query,
    });
    return { status: response.status, headers: response.headers, body: parsed };
  }

  /**
   * Sends an authenticated POST with a JSON body and returns the parsed JSON response.
   * @throws OpenPostError on a non-2xx response, timeout, or network failure.
   */
  post(
    path: string,
    body: unknown,
    options: Omit<RequestOptions, "method" | "path" | "body"> = {},
  ): Promise<unknown> {
    return this.request({ ...options, method: "POST", path, body });
  }

  /**
   * Sends an authenticated POST with a JSON body and returns the status, headers and parsed JSON of a 2xx response, for endpoints whose success status carries meaning.
   * @throws OpenPostError on a non-2xx response, timeout, or network failure.
   */
  async postForResponse(
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<{ status: number; headers: Headers; body: unknown }> {
    const { response, parsed } = await this.send({ method: "POST", path, body, signal });
    return { status: response.status, headers: response.headers, body: parsed };
  }

  /**
   * Sends an authenticated PUT with a JSON body and returns the parsed JSON response.
   * @throws OpenPostError on a non-2xx response, timeout, or network failure.
   */
  put(
    path: string,
    body: unknown,
    options: Omit<RequestOptions, "method" | "path" | "body"> = {},
  ): Promise<unknown> {
    return this.request({ ...options, method: "PUT", path, body });
  }

  /**
   * Sends an authenticated PATCH with a JSON body and returns the parsed JSON response.
   * @throws OpenPostError on a non-2xx response, timeout, or network failure.
   */
  patch(
    path: string,
    body: unknown,
    options: Omit<RequestOptions, "method" | "path" | "body"> = {},
  ): Promise<unknown> {
    return this.request({ ...options, method: "PATCH", path, body });
  }

  /**
   * Sends an authenticated DELETE and returns the parsed JSON response, or `null` for an empty body.
   * @throws OpenPostError on a non-2xx response, timeout, or network failure.
   */
  delete(path: string, options: Omit<RequestOptions, "method" | "path"> = {}): Promise<unknown> {
    return this.request({ ...options, method: "DELETE", path });
  }

  /** Builds an absolute URL from `path` and `query`, skipping empty query values. */
  buildUrl(path: string, query?: Record<string, QueryValue>): string {
    const url = new URL(path.startsWith("http") ? path : `${this.baseUrl}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === "") continue;
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  // Origin of the configured API. Bearer credentials are only ever sent to
  // this origin; anything else fails closed before the token leaves.
  private apiOrigin(): string {
    return new URL(this.baseUrl).origin;
  }

  // requireSameOrigin keeps server-provided URLs honest: a completion or API
  // target on another origin never receives this client's bearer token.
  private requireSameOrigin(url: string): void {
    if (new URL(url).origin !== this.apiOrigin()) {
      throw new OpenPostError(
        `Refusing to send credentials to ${new URL(url).origin}: outside the configured API origin.`,
        { code: "missing_config" },
      );
    }
  }

  // requireSecureTarget rejects cleartext HTTP for credentialed requests
  // unless the caller opted in. Self-hosted HTTP origins stay possible, but
  // never by accident.
  private requireSecureTarget(url: string): void {
    const target = new URL(url);
    if (target.protocol === "http:" && !this.allowInsecureHttp) {
      throw new OpenPostError(
        `Refusing to send credentials over cleartext HTTP to ${target.host}. ` +
          `Use an HTTPS origin or pass allowInsecureHttp for self-hosted HTTP.`,
        { code: "missing_config" },
      );
    }
  }

  /**
   * Uploads raw bytes to a storage target. The bearer token is only sent when `auth` is true and the target is on the API origin.
   * @throws OpenPostError with code `missing_config` for cleartext HTTP without `allowInsecureHttp`, or a cross-origin credentialed target; `network`, `timeout`, or a status-derived code when the upload fails.
   */
  async putBytes(
    url: string,
    body: Uint8Array | ArrayBuffer | Blob,
    options: {
      method?: string;
      headers?: Record<string, string>;
      mimeType?: string;
      auth?: boolean;
      /** Aborts the transfer. The abort reason is rethrown as-is. */
      signal?: AbortSignal;
    } = {},
  ): Promise<void> {
    // Absolute storage targets are validated even without credentials: an
    // http: presigned URL would otherwise carry user bytes over cleartext.
    this.requireSecureTarget(new URL(url, this.baseUrl).href);
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.auth) {
      this.requireSameOrigin(url);
      headers["Authorization"] = `Bearer ${this.requireToken()}`;
    }
    if (options.mimeType && !headers["Content-Type"]) headers["Content-Type"] = options.mimeType;
    let response: Response;
    let responseText: string;
    try {
      ({ response, text: responseText } = await this.fetchWithTimeout(
        url,
        {
          method: options.method ?? "PUT",
          headers,
          body: body as BodyInit,
        },
        async (response) => ({ response, text: response.ok ? "" : await response.text() }),
        options.signal,
      ));
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      if (error instanceof OpenPostError) throw error;
      throw new OpenPostError(`Upload failed: ${messageOf(error)}`, {
        code: "network",
        details: { cause: String(error) },
      });
    }
    if (!response.ok) {
      throw new OpenPostError(
        `Upload failed with HTTP ${response.status}${responseText ? `: ${responseText.slice(0, 200)}` : ""}`,
        {
          status: response.status,
          code: inferCode(response.status, responseText),
          retryAfterMs: retryAfterMsFromHeaders(response.headers),
        },
      );
    }
  }

  /** Returns the byte size of an upload body. */
  static sizeOf(body: Uint8Array | ArrayBuffer | Blob): number {
    return byteSize(body);
  }

  private async request(options: RequestOptions): Promise<unknown> {
    return (await this.send(options)).parsed;
  }

  private async send(
    options: RequestOptions,
    attempt = 0,
  ): Promise<{ response: Response; parsed: unknown }> {
    const method = options.method ?? "GET";
    const url = options.url ?? this.buildUrl(options.path ?? "/", options.query);
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": `openpost-sdk/${SDK_VERSION}`,
      ...(options.headers ?? {}),
    };
    if (options.auth !== false) {
      this.requireSameOrigin(url);
      this.requireSecureTarget(url);
      headers["Authorization"] = `Bearer ${this.requireToken()}`;
    }

    let body: BodyInit | undefined;
    if (options.rawBody !== undefined) {
      body = options.rawBody;
      if (options.contentType) headers["Content-Type"] = options.contentType;
    } else if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }

    let response: Response;
    let text: string;
    try {
      const init: RequestInit = { method, headers };
      if (body !== undefined) init.body = body;
      ({ response, text } = await this.fetchWithTimeout(
        url,
        init,
        async (response) => ({
          response,
          text: await response.text(),
        }),
        options.signal,
      ));
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof OpenPostError) throw error;
      throw new OpenPostError(`Network error: ${messageOf(error)}`, {
        code: "network",
        details: { cause: String(error) },
      });
    }

    const parsed = parseResponse(response, text);

    if (!response.ok) {
      const details = parsed ?? { status: response.status, body: text.slice(0, 300) };
      const code = inferCode(response.status, parsed);
      const retryAfterMs = retryAfterMsFromHeaders(response.headers);
      if (this.shouldRetry(response.status, attempt, method)) {
        await sleep(retryAfterMs ?? 400, options.signal);
        return this.send(options, attempt + 1);
      }
      throw new OpenPostError(
        errorMessageFromBody(parsed, text ? text.slice(0, 300) : `HTTP ${response.status}`),
        {
          status: response.status,
          code,
          details,
          retryAfterMs,
        },
      );
    }
    return { response, parsed };
  }

  // Only idempotent reads are retried. Replaying a mutation (create,
  // schedule, publish) after a 5xx or 429 could execute it twice, and not
  // every mutation endpoint accepts an Idempotency-Key.
  private shouldRetry(status: number, attempt: number, method: string): boolean {
    if (method !== "GET" || attempt >= 1) return false;
    // 501 is a feature this server does not have, so asking again cannot help.
    return status === 429 || (status >= 500 && status !== 501);
  }

  private async fetchWithTimeout<T>(
    url: string,
    init: RequestInit,
    consume: (response: Response) => Promise<T>,
    external?: AbortSignal,
  ): Promise<T> {
    external?.throwIfAborted();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onExternal = () => controller.abort(external?.reason);
    external?.addEventListener("abort", onExternal, { once: true });
    try {
      const response = await this.fetchImpl(url, { ...init, signal: controller.signal });
      const result = await consume(response);
      controller.signal.throwIfAborted();
      return result;
    } catch (error) {
      if (controller.signal.aborted && !external?.aborted) {
        throw new OpenPostError(`Request timed out after ${this.timeoutMs}ms`, { code: "timeout" });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternal);
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };

function parseResponse(response: Response, text: string): JSONValue {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    if (!response.ok) return null;
    throw new OpenPostError("Expected a JSON response from OpenPost.", {
      code: "network",
      status: response.status,
    });
  }
}
