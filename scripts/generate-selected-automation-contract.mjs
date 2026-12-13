#!/usr/bin/env bun

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const desiredActions = [
  action("workspace", "getMany", "list-workspaces", { fields: [] }),
  action("account", "getMany", "list-accounts", {
    fields: [workspaceField()],
  }),
  action("account", "getDestinationOptions", "get-account-destination-options", {
    fields: [
      workspaceField({ request: false }),
      accountField(),
      stringField("regionCode", "Region Code", "Optional provider region code."),
      stringField("language", "Language", "Optional provider language code."),
    ],
  }),
  action("account", "lookupMentions", "lookup-account-mentions", {
    fields: [
      workspaceField({ request: false }),
      accountField(),
      stringField(
        "query",
        "Search",
        "Account search or exact LinkedIn company vanity name. Leave blank for Discord bot role and broadcast suggestions.",
        {
          location: "query",
        },
      ),
    ],
  }),
  action("account", "getProviderReadiness", "get-provider-readiness", {
    fields: [workspaceField()],
  }),
  action("socialSet", "getMany", "list-social-sets", { fields: [workspaceField()] }),
  action("socialSet", "get", "get-social-set", {
    fields: [workspaceField({ request: false }), socialSetField()],
  }),
  action("postingSchedule", "getNextAvailableSlot", "get-next-available-slot", {
    fields: [workspaceField({ required: false })],
  }),
  action("media", "getMany", "list-media", {
    fields: [
      workspaceField(),
      stringField("search", "Search", "Filter by media title or filename."),
      numberField("limit", "Limit", "Maximum items to return.", 50),
    ],
  }),
  syntheticAction(
    "media",
    "uploadBinary",
    ["create-media-upload-session", "complete-media-upload-session"],
    {
      fields: [
        workspaceField(),
        stringField(
          "binaryPropertyName",
          "Binary Property",
          "Name of the input binary property to upload.",
          { default: "data", required: true },
        ),
        stringField("fileName", "File Name", "Override the binary filename."),
        stringField("mimeType", "MIME Type", "Override the binary MIME type."),
        stringField("altText", "Alt Text", "Alt text for accessibility."),
        optionsField(
          "retentionClass",
          "Retention Class",
          [
            ["Library", "library"],
            ["Temporary", "temporary"],
          ],
          "library",
        ),
        optionsField(
          "assetKind",
          "Asset Kind",
          [
            ["Library", "library"],
            ["Brand Asset", "brand_asset"],
          ],
          "library",
        ),
      ],
    },
  ),
  action("post", "getMany", "list-publications", {
    fields: [
      workspaceField(),
      stringField("status", "Status", "Optional post status filter."),
      stringField("search", "Search", "Search title and source text."),
      numberField("limit", "Limit", "Maximum items to return.", 50),
    ],
  }),
  action("post", "create", "create-publication", {
    fields: [
      workspaceField({ location: "body" }),
      stringField("title", "Title", "Internal post title.", { required: true }),
      stringField("sourceText", "Source Text", "Canonical source text.", {
        type: "string",
        required: true,
        rows: 4,
      }),
      optionsField(
        "contentProfile",
        "Content Profile",
        [
          ["Short Text", "short_text"],
          ["Thread", "thread"],
          ["Link Share", "link_share"],
          ["Image Post", "image_post"],
          ["Carousel", "carousel"],
          ["Story", "story"],
          ["Short Video", "short_video"],
          ["Long Video", "long_video"],
        ],
        "short_text",
      ),
      optionsField(
        "creationPreset",
        "Creation Preset",
        [
          ["Post", "post"],
          ["Thread", "thread"],
          ["Story", "story"],
          ["Short Video", "short_video"],
          ["Video", "video"],
        ],
        "post",
      ),
      accountIdsField(),
      stringField("mediaIds", "Media IDs", "Comma-separated media IDs to attach in order."),
      stringField("sourceUrl", "Source URL", "Optional source URL."),
      dateTimeField("scheduledAt", "Scheduled At", "Optional post date and time."),
      numberField(
        "randomDelayMinutes",
        "Random Delay Minutes",
        "Optional random schedule delay in minutes.",
        undefined,
      ),
      jsonField(
        "advancedJson",
        "Advanced JSON",
        "Additional CreatePublicationBody fields. Native fields win over conflicting keys.",
      ),
    ],
  }),
  action("post", "get", "get-publication", {
    fields: [workspaceField({ request: false }), postField()],
  }),
  action("post", "update", "update-publication", {
    fields: [
      workspaceField({ request: false }),
      postField(),
      numberField(
        "expectedRevision",
        "Expected Revision",
        "Revision loaded before updating.",
        undefined,
        { required: true },
      ),
      stringField("title", "Title", "Internal post title."),
      stringField("sourceText", "Source Text", "Canonical source text.", { rows: 4 }),
      dateTimeField("scheduledAt", "Scheduled At", "Optional post date and time."),
      jsonField(
        "advancedJson",
        "Advanced JSON",
        "Additional PublicationUpdateBody fields. Native fields win over conflicting keys.",
      ),
    ],
  }),
  action("post", "setVariants", "upsert-publication-renditions", {
    fields: [
      workspaceField({ request: false }),
      postField(),
      numberField(
        "expectedRevision",
        "Expected Revision",
        "Revision loaded before replacing variants.",
        undefined,
        { required: true },
      ),
      jsonField(
        "variantsJson",
        "Variants JSON",
        "Array of variant objects in the API RenditionInput shape.",
        {
          required: true,
        },
      ),
    ],
  }),
  action("post", "validate", "validate-publication", {
    fields: [workspaceField({ request: false }), postField()],
  }),
  action("post", "schedule", "schedule-publication", {
    fields: [
      workspaceField({ request: false }),
      postField(),
      numberField(
        "expectedRevision",
        "Expected Revision",
        "Revision saved before scheduling.",
        undefined,
        { required: true },
      ),
    ],
  }),
  action("post", "cancel", "cancel-publication", {
    fields: [
      workspaceField({ request: false }),
      postField(),
      numberField(
        "expectedRevision",
        "Expected Revision",
        "Revision saved before canceling.",
        undefined,
        { required: true },
      ),
    ],
  }),
  action("post", "publishNow", "publish-publication-now", {
    fields: [
      workspaceField({ request: false }),
      postField(),
      numberField(
        "expectedRevision",
        "Expected Revision",
        "Revision saved before publishing.",
        undefined,
        { required: true },
      ),
    ],
  }),
  action("post", "retryFailedVariants", "retry-failed-publication-renditions", {
    fields: [workspaceField({ request: false }), postField()],
  }),
  action("post", "getEvents", "list-publication-events", {
    fields: [
      workspaceField({ request: false }),
      postField(),
      numberField("limit", "Limit", "Maximum events to return.", 50),
    ],
  }),
  action("trackedLink", "getMany", "list-tracked-links", {
    fields: [
      linkWorkspaceField(),
      field("search", "q", "Search", "Match title, campaign, tag, destination or short URL.", {
        location: "query",
      }),
      numberField("limit", "Limit", "Maximum items to return.", 50),
    ],
  }),
  action("trackedLink", "create", "create-tracked-links", {
    fields: [
      linkWorkspaceField(),
      ...linkDetailFields(),
      stringField("domain", "Domain", "Active link domain. Leave empty for the workspace default."),
      stringField("slug", "Slug", "Custom ending on your own domain. Leave empty to generate one."),
    ],
  }),
  action("trackedLink", "update", "update-tracked-link", {
    fields: [
      linkWorkspaceField(),
      linkField("id", "path", { required: true }),
      numberField("revision", "Revision", "Revision loaded before updating.", undefined, {
        required: true,
      }),
      {
        ...optionsField(
          "status",
          "Status",
          [
            ["Active", "active"],
            ["Archived", "archived"],
            ["Paused", "paused"],
          ],
          "active",
        ),
        location: "body",
        body: true,
      },
      ...linkDetailFields("Leave empty to clear it."),
    ],
  }),
  action("trackedLink", "getQrCode", "get-tracked-link-qr", {
    fields: [
      linkWorkspaceField(),
      linkField("id", "path", { required: true }),
      {
        ...optionsField(
          "format",
          "Format",
          [
            ["PNG", "png"],
            ["SVG", "svg"],
          ],
          "png",
        ),
        location: "query",
        body: false,
      },
    ],
  }),
  action("trackedLink", "getReport", "get-link-report", {
    fields: [
      linkWorkspaceField(),
      linkField("link_id", "query", {
        description: "Only this link. Do not combine with a post.",
      }),
      field("postId", "publication_id", "Post", "Only links in this post.", {
        selector: "searchPosts",
        location: "query",
      }),
      {
        ...optionsField(
          "days",
          "Days",
          [
            ["7 Days", 7],
            ["30 Days", 30],
            ["90 Days", 90],
            ["365 Days", 365],
          ],
          30,
        ),
        location: "query",
        body: false,
      },
    ],
  }),
  action("job", "get", "get-job", {
    fields: [stringField("jobId", "Job ID", "OpenPost Job ID.", { required: true })],
  }),
];

const resourceLabels = {
  workspace: "Workspace",
  account: "Account",
  socialSet: "Social Set",
  postingSchedule: "Posting Schedule",
  media: "Media",
  post: "Post",
  trackedLink: "Tracked Link",
  job: "Job",
};

const operationLabels = {
  get: "Get",
  getMany: "Get Many",
  getDestinationOptions: "Get Destination Options",
  getProviderReadiness: "Get Provider Readiness",
  getNextAvailableSlot: "Get Next Available Slot",
  uploadBinary: "Upload Binary",
  create: "Create",
  update: "Update",
  setVariants: "Set Variants",
  validate: "Validate",
  schedule: "Schedule",
  cancel: "Cancel",
  publishNow: "Publish Now",
  retryFailedVariants: "Retry Failed Variants",
  getEvents: "Get Events",
  getQrCode: "Get QR Code",
  getReport: "Get Report",
};

export async function loadOpenApi(openApiPath = path.join(root, "apps/web/openapi.json")) {
  return JSON.parse(await readFile(openApiPath, "utf8"));
}

export function buildSelectedContract(openapi, desired = desiredActions) {
  const operationIndex = indexOpenApiOperations(openapi);
  const findings = [];
  const selected = [];

  for (const wanted of desired) {
    const sourceOperations = [];
    let unavailable = false;
    for (const operationID of wanted.operationIDs) {
      const operation = operationIndex.get(operationID);
      if (!operation) {
        findings.push({
          severity: "missing",
          code: "operation-not-in-openapi",
          operation_id: operationID,
          resource: wanted.resource,
          operation: wanted.operation,
          message: `${operationID} is not available in the canonical OpenAPI automation surface.`,
        });
        unavailable = true;
        continue;
      }
      const metadata = operation.operation["x-openpost-automation"];
      if (!metadata || metadata.exposure === "disabled") {
        findings.push({
          severity: "missing",
          code: "operation-not-exposed",
          operation_id: operationID,
          resource: wanted.resource,
          operation: wanted.operation,
          message: `${operationID} is present but not exposed to automation.`,
        });
        unavailable = true;
        continue;
      }
      sourceOperations.push(operation);
    }
    if (unavailable) continue;

    const primary = sourceOperations[0];
    const contractAction = {
      resource: wanted.resource,
      resourceLabel: resourceLabels[wanted.resource] ?? titleCase(wanted.resource),
      operation: wanted.operation,
      operationLabel: operationLabels[wanted.operation] ?? titleCase(wanted.operation),
      actionKey: `${wanted.resource}.${wanted.operation}`,
      synthetic: wanted.synthetic,
      operationIDs: wanted.operationIDs,
      primaryOperationID: wanted.operationIDs[0],
      method: primary.method.toUpperCase(),
      path: primary.path,
      summary: primary.operation.summary ?? "",
      automation: primary.operation["x-openpost-automation"],
      fields: wanted.fields,
      request: buildRequestContract(primary),
      pagination: buildPaginationContract(primary, findings),
      result: buildResultContract(primary, findings),
    };
    selected.push(contractAction);
    collectSelectorFindings(contractAction, findings);
  }

  const contract = {
    generatedAt: new Date(0).toISOString(),
    source: {
      title: openapi.info?.title ?? "OpenPost",
      version: openapi.info?.version ?? "",
      openapi: openapi.openapi,
      server: openapi.servers?.[0]?.url ?? "/api/v1",
    },
    checksum: "",
    actions: selected,
    findings,
  };
  contract.checksum = createHash("sha256")
    .update(stableJson({ actions: selected, findings }))
    .digest("hex");
  return contract;
}

export async function writeSelectedContract(contract, outputRoot = root) {
  const [contractPath, descriptionsPath, mappersPath, reportPath] = outputFiles(outputRoot);
  const generatedDirectory = path.dirname(contractPath);
  const descriptionsDirectory = path.dirname(descriptionsPath);
  const actionsDirectory = path.dirname(mappersPath);
  await mkdir(generatedDirectory, { recursive: true });
  await mkdir(descriptionsDirectory, { recursive: true });
  await mkdir(actionsDirectory, { recursive: true });
  await mkdir(path.dirname(reportPath), { recursive: true });

  await Bun.write(
    path.join(generatedDirectory, "selectedContract.ts"),
    generatedFile(
      `export const selectedContract = ${stableJson(contract)} as const;\n\nexport type SelectedContract = typeof selectedContract;\nexport type SelectedAction = SelectedContract["actions"][number];\n`,
    ),
  );

  await Bun.write(
    path.join(descriptionsDirectory, "descriptions.ts"),
    generatedFile(
      `import type { INodeProperties } from "n8n-workflow";\n\nexport const generatedDescriptionProperties = ${JSON.stringify(buildDescriptionProperties(contract), null, 2)} satisfies INodeProperties[];\n`,
    ),
  );

  await Bun.write(
    path.join(actionsDirectory, "requestMappers.ts"),
    generatedFile(
      `export const generatedActionRequestMappers = ${stableJson(buildRequestMappers(contract))} as const;\n`,
    ),
  );

  await Bun.write(reportPath, buildReport(contract));
  formatGeneratedFiles(outputFiles(outputRoot));
}

export async function checkGeneratedContract(contract) {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "openpost-selected-contract-"));
  try {
    await writeSelectedContract(contract, temporaryRoot);
    const expectedFiles = outputFiles(temporaryRoot);
    const currentFiles = outputFiles(root);
    const stale = [];
    for (let index = 0; index < currentFiles.length; index += 1) {
      let current = null;
      try {
        current = await readFile(currentFiles[index]);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      const expected = await readFile(expectedFiles[index]);
      if (current === null || !current.equals(expected))
        stale.push(path.relative(root, currentFiles[index]));
    }
    return stale;
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

function outputFiles(outputRoot = root) {
  return [
    path.join(outputRoot, "packages/n8n-nodes-openpost/generated/selectedContract.ts"),
    path.join(
      outputRoot,
      "packages/n8n-nodes-openpost/nodes/OpenPost/v1/descriptions/generated/descriptions.ts",
    ),
    path.join(
      outputRoot,
      "packages/n8n-nodes-openpost/nodes/OpenPost/v1/actions/generated/requestMappers.ts",
    ),
    path.join(outputRoot, "packages/n8n-nodes-openpost/docs/selected-contract-report.md"),
  ];
}

function formatGeneratedFiles(files) {
  const result = spawnSync("bunx", ["oxfmt", "--write", ...files], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function indexOpenApiOperations(openapi) {
  const index = new Map();
  for (const [operationPath, pathItem] of Object.entries(openapi.paths ?? {})) {
    for (const [method, operation] of Object.entries(pathItem ?? {})) {
      if (!operation?.operationId) continue;
      index.set(operation.operationId, { path: operationPath, method, operation });
    }
  }
  return index;
}

function buildRequestContract(source) {
  const parameters = (source.operation.parameters ?? []).map((parameter) => ({
    name: parameter.name,
    in: parameter.in,
    required: Boolean(parameter.required),
    type: schemaType(parameter.schema),
  }));
  const bodySchema = source.operation.requestBody?.content?.["application/json"]?.schema;
  return {
    parameters,
    bodySchemaRef: bodySchema?.$ref ?? "",
    bodyRequired: Boolean(source.operation.requestBody?.required),
  };
}

function buildPaginationContract(source, findings) {
  const metadata = source.operation["x-openpost-automation"];
  if (!metadata?.pagination) return null;
  if (metadata.pagination.style === "offset") {
    for (const parameterName of [
      metadata.pagination.offset_parameter,
      metadata.pagination.limit_parameter,
    ].filter(Boolean)) {
      const exists = (source.operation.parameters ?? []).some(
        (parameter) => parameter.in === "query" && parameter.name === parameterName,
      );
      if (!exists) {
        findings.push({
          severity: "warning",
          code: "pagination-parameter-missing",
          operation_id: source.operation.operationId,
          message: `${source.operation.operationId} declares offset pagination metadata but has no ${parameterName} query parameter.`,
        });
      }
    }
    return metadata.pagination;
  }
  const cursorParameter = metadata.pagination.cursor_parameter;
  const hasCursorParameter = (source.operation.parameters ?? []).some(
    (parameter) => parameter.in === "query" && parameter.name === cursorParameter,
  );
  if (cursorParameter && !hasCursorParameter) {
    findings.push({
      severity: "warning",
      code: "pagination-cursor-parameter-missing",
      operation_id: source.operation.operationId,
      message: `${source.operation.operationId} declares cursor pagination metadata but the OpenAPI operation has no ${cursorParameter} query parameter.`,
    });
  }
  return metadata.pagination;
}

function buildResultContract(source, findings) {
  const metadata = source.operation["x-openpost-automation"];
  if (metadata?.result) return metadata.result;
  const response =
    source.operation.responses?.["200"] ??
    source.operation.responses?.["201"] ??
    source.operation.responses?.["202"];
  const schema = response?.content?.["application/json"]?.schema;
  const inferred = inferResult(schema);
  if (inferred.body_path) {
    findings.push({
      severity: "warning",
      code: "result-extraction-metadata-missing",
      operation_id: source.operation.operationId,
      inferred_body_path: inferred.body_path,
      message: `${source.operation.operationId} needs result extraction metadata for wrapped response items.`,
    });
  }
  return inferred;
}

function inferResult(schema) {
  if (!schema) return {};
  if (Array.isArray(schema.type) && schema.type.includes("array")) return { body_path: "" };
  if (schema.type === "array") return { body_path: "" };
  const ref = schema.$ref ?? "";
  if (ref.endsWith("ListMediaOutputBody")) return { body_path: "media" };
  if (ref.endsWith("ActionOutputBody")) return { job_id_path: "job_id" };
  if (ref.endsWith("CreateMediaUploadSessionOutputBody")) return { id_path: "media_id" };
  if (ref.endsWith("MediaUploadResult")) return { id_path: "id" };
  return { id_path: "id" };
}

function collectSelectorFindings(contractAction, findings) {
  for (const field of contractAction.fields) {
    if (!field.selector) continue;
    const selectors = contractAction.automation?.selectors ?? [];
    const hasCatalogSelector = selectors.some((selector) => selector.parameter === field.apiName);
    if (!hasCatalogSelector) {
      findings.push({
        severity: "warning",
        code: "selector-metadata-missing",
        operation_id: contractAction.primaryOperationID,
        parameter: field.apiName,
        selector: field.selector,
        message: `${contractAction.primaryOperationID} relies on n8n presentation metadata for ${field.apiName}; the automation catalog does not provide a selector hint.`,
      });
    }
  }
}

function buildDescriptionProperties(contract) {
  const resources = unique(contract.actions.map((item) => item.resource))
    .map((resource) => ({
      name: resourceLabels[resource] ?? titleCase(resource),
      value: resource,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  const properties = [
    {
      displayName: "Resource",
      name: "resource",
      type: "options",
      noDataExpression: true,
      options: resources,
      default: resources[0]?.value ?? "workspace",
    },
  ];
  for (const resource of resources.map((item) => item.value)) {
    const operations = contract.actions
      .filter((item) => item.resource === resource)
      .map((item) => ({
        action: nodeActionDescription(item),
        name: item.operationLabel,
        value: item.operation,
      }))
      .sort((left, right) => left.name.localeCompare(right.name));
    properties.push({
      displayName: "Operation",
      name: "operation",
      type: "options",
      noDataExpression: true,
      displayOptions: { show: { resource: [resource] } },
      options: operations,
      default: operations[0]?.value,
    });
  }
  for (const contractAction of contract.actions) {
    for (const field of contractAction.fields) {
      properties.push(toNodeProperty(contractAction, field));
    }
    if (contractAction.automation?.idempotency === "required") {
      properties.push(idempotencyProperty(contractAction));
    }
  }
  return properties;
}

function toNodeProperty(contractAction, field) {
  const base = {
    displayName: field.displayName,
    name: field.name,
    type: field.nodeType,
    default: field.default ?? defaultForType(field.nodeType),
    displayOptions: {
      show: { resource: [contractAction.resource], operation: [contractAction.operation] },
    },
  };
  if (field.description && field.description !== field.displayName) {
    base.description = field.description;
  }
  if (field.required) base.required = true;
  if (field.rows) base.typeOptions = { rows: field.rows };
  if (field.name === "limit") {
    base.description = "Max number of results to return";
    base.typeOptions = { minValue: 1 };
  }
  if (field.options) base.options = field.options.map(([name, value]) => ({ name, value }));
  if (field.selector) {
    base.type = "resourceLocator";
    base.modes = [
      {
        displayName: "From List",
        name: "list",
        type: "list",
        typeOptions: { searchListMethod: field.selector },
      },
      { displayName: "By ID", name: "id", type: "string" },
    ];
    base.default = { mode: "list", value: "" };
  }
  return base;
}

function idempotencyProperty(contractAction) {
  return {
    displayName: "Idempotency Key",
    name: "idempotencyKey",
    type: "string",
    default: "",
    placeholder: "Leave empty to use the n8n execution ID and item index",
    description: "Use a stable upstream event ID when retrying a write across workflow executions",
    displayOptions: {
      show: { resource: [contractAction.resource], operation: [contractAction.operation] },
    },
  };
}

function buildRequestMappers(contract) {
  return contract.actions.map((action) => ({
    actionKey: action.actionKey,
    operationIDs: action.operationIDs,
    synthetic: action.synthetic,
    method: action.method,
    path: action.path,
    request: action.request,
    pagination: action.pagination,
    result: action.result,
    fields: action.fields
      .filter((field) => field.request)
      .map((field) => ({
        name: field.name,
        apiName: field.apiName,
        location: field.location,
        body: field.body,
      })),
    retry: action.automation.retry,
    idempotency: action.automation.idempotency,
    effect: action.automation.effect,
  }));
}

function buildReport(contract) {
  const lines = [
    "# Selected OpenPost automation contract",
    "",
    "Generated from the canonical OpenAPI `x-openpost-automation` metadata.",
    "",
    `- Source version: ${contract.source.version || "unknown"}`,
    `- Actions emitted: ${contract.actions.length}`,
    `- Checksum: ${contract.checksum}`,
    "",
    "## Actions",
    "",
    "| Resource | Operation | OpenAPI operation | Effect | Retry | Idempotency |",
    "|---|---|---|---|---|---|",
  ];
  for (const action of contract.actions) {
    lines.push(
      `| ${action.resourceLabel} | ${action.operationLabel} | ${action.operationIDs.join(", ")} | ${action.automation.effect} | ${action.automation.retry} | ${action.automation.idempotency} |`,
    );
  }
  lines.push("", "## Findings", "");
  if (contract.findings.length === 0) {
    lines.push("No findings.");
  } else {
    for (const finding of contract.findings) {
      lines.push(`- ${finding.severity}: ${finding.code}: ${finding.message}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function action(resource, operation, operationID, options = {}) {
  return {
    resource,
    operation,
    operationIDs: [operationID],
    synthetic: false,
    fields: options.fields ?? [],
  };
}

function syntheticAction(resource, operation, operationIDs, options = {}) {
  return {
    resource,
    operation,
    operationIDs,
    synthetic: true,
    fields: options.fields ?? [],
  };
}

function workspaceField(options = {}) {
  return field("workspaceId", "workspace_id", "Workspace", "Workspace ID.", {
    required: true,
    selector: "searchWorkspaces",
    ...options,
  });
}

function accountField(options = {}) {
  return field("accountId", "account_id", "Account", "Connected account ID.", {
    required: true,
    selector: "searchAccounts",
    location: "path",
    ...options,
  });
}

function postField(options = {}) {
  return field("postId", "id", "Post", "Post ID.", {
    required: true,
    selector: "searchPosts",
    location: "path",
    ...options,
  });
}

function socialSetField(options = {}) {
  return field("socialSetId", "id", "Social Set", "Social Set ID.", {
    required: true,
    selector: "searchSocialSets",
    location: "path",
    ...options,
  });
}

function linkWorkspaceField() {
  return workspaceField({ location: "path" });
}

function linkField(apiName, location, options = {}) {
  return field("linkId", apiName, "Tracked Link", "Tracked link ID.", {
    selector: "searchTrackedLinks",
    location,
    ...options,
  });
}

function linkDetailFields(emptyHint = "") {
  const describe = (description) => [description, emptyHint].filter(Boolean).join(" ");
  return [
    stringField("destination", "Destination", "Full URL, kept exactly as given.", {
      required: true,
    }),
    stringField("title", "Title", describe("Name shown in the link library.")),
    stringField("campaign", "Campaign", describe("Campaign name.")),
    stringField("tags", "Tags", describe("Comma-separated tags.")),
    dateTimeField("expiresAt", "Expires At", describe("When the link stops redirecting.")),
    stringField("nextDestination", "Next Destination", describe("URL used from Switch At.")),
    dateTimeField("switchAt", "Switch At", describe("When Next Destination takes over.")),
    field(
      "targetsJson",
      "targets",
      "Targets JSON",
      describe("Array of two or more weighted destinations, each with url and weight."),
      { nodeType: "json", default: "[]", location: "body" },
    ),
  ];
}

function accountIdsField() {
  return field(
    "accountIds",
    "social_account_ids",
    "Account IDs",
    "Comma-separated connected account IDs.",
    { location: "body" },
  );
}

function stringField(name, displayName, description, options = {}) {
  return field(name, snake(name), displayName, description, { nodeType: "string", ...options });
}

function dateTimeField(name, displayName, description, options = {}) {
  return field(name, snake(name), displayName, description, {
    nodeType: "dateTime",
    ...options,
  });
}

function numberField(name, displayName, description, defaultValue, options = {}) {
  return field(name, snake(name), displayName, description, {
    nodeType: "number",
    default: defaultValue,
    ...options,
  });
}

function optionsField(name, displayName, options, defaultValue) {
  return field(name, snake(name), displayName, displayName, {
    nodeType: "options",
    options: [...options].sort((left, right) => left[0].localeCompare(right[0])),
    default: defaultValue,
  });
}

function jsonField(name, displayName, description, options = {}) {
  return field(name, snake(name), displayName, description, {
    nodeType: "json",
    default: "{}",
    location: "body",
    ...options,
  });
}

function field(name, apiName, displayName, description, options = {}) {
  return {
    name,
    apiName,
    displayName,
    description: normalizeDescription(description),
    nodeType: options.nodeType ?? "string",
    default: options.default,
    required: Boolean(options.required),
    rows: options.rows,
    options: options.options,
    selector: options.selector,
    location: options.location ?? inferLocation(apiName),
    body: options.body ?? (options.location ?? inferLocation(apiName)) === "body",
    request: options.request !== false,
  };
}

function normalizeDescription(value) {
  const description = String(value).trim();
  if (!description) return "";
  if (description.slice(0, -1).includes(". ")) {
    return description.endsWith(".") ? description : `${description}.`;
  }
  return description.replace(/\.$/, "");
}

function nodeActionDescription(action) {
  const resource = (resourceLabels[action.resource] ?? action.resource).toLowerCase();
  if (action.operation === "getMany") {
    return action.resource === "media" ? "Get many media items" : `Get many ${resource}s`;
  }
  if (action.operation === "getQrCode") return `Get a QR code for a ${resource}`;
  if (action.operation === "getReport") return `Get a ${resource} report`;
  if (action.operation === "get") return `Get a ${resource}`;
  return `${action.operationLabel.charAt(0)}${action.operationLabel.slice(1).toLowerCase()} ${resource}`;
}

function inferLocation(apiName) {
  if (["id", "account_id"].includes(apiName)) return "path";
  if (
    [
      "workspace_id",
      "cursor",
      "limit",
      "offset",
      "search",
      "status",
      "region_code",
      "language",
    ].includes(apiName)
  )
    return "query";
  return "body";
}

function schemaType(schema) {
  if (!schema) return "unknown";
  if (Array.isArray(schema.type))
    return schema.type.filter((type) => type !== "null").join("|") || "unknown";
  return schema.type ?? (schema.$ref ? "object" : "unknown");
}

function titleCase(value) {
  return value
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (letter) => letter.toUpperCase())
    .trim();
}

function snake(value) {
  return value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function unique(values) {
  return [...new Set(values)];
}

function defaultForType(type) {
  if (type === "number") return 0;
  if (type === "boolean") return false;
  if (type === "json") return "{}";
  return "";
}

function generatedFile(contents) {
  return `// Generated by scripts/generate-selected-automation-contract.mjs. Do not edit.\n${contents}`;
}

function stableJson(value) {
  return JSON.stringify(sortKeys(value), null, 2);
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  );
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const openapi = await loadOpenApi();
  const contract = buildSelectedContract(openapi);
  if (check) {
    const stale = await checkGeneratedContract(contract);
    if (stale.length > 0) {
      console.error(`Selected automation contract is stale: ${stale.join(", ")}`);
      process.exit(1);
    }
  } else {
    await writeSelectedContract(contract);
  }
}
