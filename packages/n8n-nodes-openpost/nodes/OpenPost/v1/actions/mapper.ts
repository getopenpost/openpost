import type { IDataObject, IHttpRequestOptions, INodeParameterResourceLocator } from "n8n-workflow";

import type { OpenPostFullResponse } from "../errors";
import { generatedActionRequestMappers } from "./generated/requestMappers";
import { openPostApiUrl } from "../transport/url";

type GeneratedMapper = (typeof generatedActionRequestMappers)[number];
type RequestField = { name: string; apiName: string; location: string };

export type ParameterReader = {
  get(name: string, fallback?: unknown): unknown;
};

export type BuiltOpenPostRequest = {
  options: IHttpRequestOptions;
  mapper: GeneratedMapper;
};

export function findRequestMapper(resource: string, operation: string): GeneratedMapper {
  const mapper = generatedActionRequestMappers.find(
    (item) => item.actionKey === `${resource}.${operation}`,
  );
  if (!mapper) throw new Error(`Unsupported OpenPost action ${resource}.${operation}.`);
  return mapper;
}

export function buildOpenPostRequest(input: {
  baseUrl: string;
  mapper: GeneratedMapper;
  parameters: ParameterReader;
  itemIndex: number;
  executionId: string;
  cursor?: string;
  offset?: number;
}): BuiltOpenPostRequest {
  const qs: IDataObject = {};
  const body: IDataObject = {};
  let apiPath: string = input.mapper.path;

  const fields: readonly RequestField[] = input.mapper.fields;
  for (const field of fields) {
    const rawValue = input.parameters.get(field.name, undefined);
    const value = normalizeNodeValue(rawValue);
    if (value === undefined || value === "") continue;
    if (field.location === "path") {
      apiPath = apiPath.replace(`{${field.apiName}}`, encodeURIComponent(String(value)));
    } else if (field.location === "query") {
      qs[field.apiName] = value as IDataObject[string];
    } else {
      parseBodyField(body, field, value);
    }
  }

  if (input.cursor && input.mapper.pagination?.cursor_parameter) {
    qs[input.mapper.pagination.cursor_parameter] = input.cursor;
  }
  if (input.mapper.pagination?.style === "offset" && input.mapper.pagination.offset_parameter) {
    qs[input.mapper.pagination.offset_parameter] = input.offset ?? 0;
  }

  applyKnownPostBody(input.mapper.actionKey, body, input.parameters);

  let requestBody = body;
  const headers: IDataObject = { Accept: "application/json" };
  if (input.mapper.idempotency === "required") {
    const key = idempotencyKey(
      input.parameters.get("idempotencyKey", ""),
      input.executionId,
      input.mapper.actionKey,
      input.itemIndex,
    );
    headers["Idempotency-Key"] = key;
    // Link batches carry their retry identity in the body.
    if (String(input.mapper.actionKey) === "trackedLink.create") {
      requestBody = { request_id: key, links: [body] };
    }
  }

  const options: IHttpRequestOptions = {
    method: input.mapper.method as IHttpRequestOptions["method"],
    url: openPostApiUrl(input.baseUrl, apiPath),
    qs,
    headers,
    json: true,
    returnFullResponse: true,
    ignoreHttpStatusErrors: false,
  };
  if (
    ["POST", "PUT", "PATCH"].includes(input.mapper.method) &&
    (Object.keys(requestBody).length > 0 || input.mapper.request.bodyRequired)
  ) {
    options.body = requestBody;
  }
  return { options, mapper: input.mapper };
}

function parseBodyField(body: IDataObject, field: RequestField, value: unknown) {
  switch (field.name) {
    case "advancedJson":
      Object.assign(body, parseJsonObject(value, field.name));
      return;
    case "variantsJson":
      body.renditions = parseJsonArray(value, field.name) as IDataObject[string];
      return;
    case "accountIds":
    case "tags":
      body[field.apiName] = splitCommaList(value);
      return;
    case "targetsJson": {
      const targets = parseJsonArray(value, field.name);
      if (targets.length > 0) body[field.apiName] = targets as IDataObject[string];
      return;
    }
    case "mediaIds":
      body.media = splitCommaList(value).map((media_id) => ({ media_id }));
      return;
    default:
      body[field.apiName] = value as IDataObject[string];
  }
}

export function extractResult(
  body: unknown,
  result: { body_path?: string; id_path?: string; job_id_path?: string },
): unknown[] {
  const bodyPath = result.body_path;
  if (bodyPath === "") return Array.isArray(body) ? body : [];
  if (bodyPath) {
    const value = getPath(body, bodyPath);
    return Array.isArray(value) ? value : [];
  }
  return [body];
}

export function nextCursorFromHeaders(
  headers: OpenPostFullResponse["headers"],
  headerName = "X-Next-Cursor",
): string {
  if (!headers || header(headers, "X-Has-More").toLowerCase() === "false") return "";
  return header(headers, headerName);
}

function header(headers: NonNullable<OpenPostFullResponse["headers"]>, headerName: string) {
  const entry = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === headerName.toLowerCase(),
  );
  if (!entry) return "";
  const value = entry[1];
  return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
}

export function resultTotal(body: unknown, totalPath = "total"): number | undefined {
  const value = getPath(body, totalPath);
  const total = Number(value);
  return Number.isFinite(total) && total >= 0 ? total : undefined;
}

export function shouldRetryOpenPost(input: {
  method: string;
  statusCode?: number;
  error?: unknown;
  idempotency: string;
}): boolean {
  if (input.error instanceof Error && ["AbortError", "CanceledError"].includes(input.error.name))
    return false;
  if (input.statusCode !== undefined && ![429, 502, 503, 504].includes(input.statusCode))
    return false;
  return (
    ["GET", "HEAD"].includes(input.method) || ["required", "natural"].includes(input.idempotency)
  );
}

export function idempotencyKey(
  explicit: unknown,
  executionId: string,
  actionKey: string,
  itemIndex: number,
): string {
  const value = String(explicit ?? "").trim();
  if (value) return value;
  return `n8n:${executionId}:${actionKey}:${itemIndex}`;
}

export function normalizeNodeValue(value: unknown): unknown {
  if (isResourceLocator(value)) return value.value;
  return value;
}

function applyKnownPostBody(actionKey: string, body: IDataObject, parameters: ParameterReader) {
  if (actionKey === "post.create") {
    copyParameter(body, parameters, "contentProfile", "content_profile");
    copyParameter(body, parameters, "sourceText", "source_text");
    copyParameter(body, parameters, "creationPreset", "creation_preset");
    copyParameter(body, parameters, "scheduledAt", "scheduled_at");
    copyParameter(body, parameters, "sourceUrl", "source_url");
    copyParameter(body, parameters, "randomDelayMinutes", "random_delay_minutes");
  }
  if (actionKey === "post.update") {
    copyParameter(body, parameters, "expectedRevision", "expected_revision");
    copyParameter(body, parameters, "sourceText", "source_text");
    copyParameter(body, parameters, "scheduledAt", "scheduled_at");
  }
  if (["post.schedule", "post.cancel", "post.publishNow", "post.setVariants"].includes(actionKey)) {
    copyParameter(body, parameters, "expectedRevision", "expected_revision");
  }
}

function copyParameter(
  body: IDataObject,
  parameters: ParameterReader,
  parameterName: string,
  apiName: string,
) {
  const value = normalizeNodeValue(parameters.get(parameterName, undefined));
  if (value !== undefined && value !== "") body[apiName] = value as IDataObject[string];
}

function parseJsonObject(value: unknown, name: string): IDataObject {
  if (value && typeof value === "object") return value as IDataObject;
  const text = String(value ?? "").trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error(`${name} must be a JSON object.`);
  return parsed as IDataObject;
}

function parseJsonArray(value: unknown, name: string): unknown[] {
  if (Array.isArray(value)) return value;
  const text = String(value ?? "").trim();
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error(`${name} must be a JSON array.`);
  return parsed;
}

function splitCommaList(value: unknown): string[] {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function isResourceLocator(value: unknown): value is INodeParameterResourceLocator {
  return Boolean(value && typeof value === "object" && "__rl" in value && "value" in value);
}

function getPath(value: unknown, bodyPath: string): unknown {
  return bodyPath.split(".").reduce<unknown>((current, segment) => {
    if (!current || typeof current !== "object") return undefined;
    return (current as Record<string, unknown>)[segment];
  }, value);
}
