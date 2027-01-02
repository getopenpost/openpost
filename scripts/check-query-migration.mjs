import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse } from "svelte/compiler";
import ts from "typescript";

import { isQueryAdapter, lineAt, sourceFiles } from "./check-query-shared.mjs";

const sourceRoots = ["apps/web/src", "apps/mobile/src"];
const rawFetchMutationMethods = new Set(["DELETE", "PATCH", "POST", "PUT"]);
const candidateAliasPattern = /\b(?:GET|fetch)\b/u;
const lowercaseGetCallPattern =
  /(?:\bget\b|["'`]get["'`]\s*\])\s*(?:\(|<|\)|!|\?\.|\b(?:as|satisfies)\b|\/[/*])/u;
const slashLiteralPattern = /["'`]\//u;

function hasCandidateRead(source) {
  return (
    candidateAliasPattern.test(source) ||
    (lowercaseGetCallPattern.test(source) && slashLiteralPattern.test(source))
  );
}

function aliasReferencePattern(fileAliases) {
  const names = [...fileAliases.typedGET, ...fileAliases.rawFetch];
  if (names.length === 0) return null;
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  return new RegExp(`(?<![A-Za-z0-9_$])(?:${escaped.join("|")})(?![A-Za-z0-9_$])`, "u");
}

const imperativeReadAllowlist = [
  {
    file: "apps/web/src/routes/analytics/export-menu.svelte",
    endpoint: "/analytics/export",
    count: 1,
    reason: "user-triggered analytics file download, not render-path state",
  },
  {
    file: "apps/web/src/lib/components/account-data-card.svelte",
    endpoint: "/auth/account/deletion-impact",
    count: 1,
    reason: "one-shot deletion-impact preview for the account delete confirmation",
  },
  {
    file: "apps/web/src/lib/components/account-management.svelte",
    endpoint: "/accounts/{platform}/auth-url",
    count: 4,
    reason: "user-triggered OAuth connect URL fetch consumed immediately by the connect flow",
  },
  {
    file: "apps/web/src/lib/components/compose-text-post.svelte",
    endpoint: "/publications/{id}",
    count: 2,
    reason:
      "event-driven handoff and draft-conflict reload consumed immediately by the editor session",
  },
  {
    file: "apps/web/src/lib/calendar/schedule-draft.ts",
    endpoint: "/publications/{id}",
    count: 1,
    reason: "current revision read immediately before Undo takes a post out of the queue",
  },
  {
    file: "apps/web/src/lib/calendar/week-plan.svelte.ts",
    endpoint: "/publications/{id}",
    count: 1,
    reason: "current revision read immediately before Undo takes a planned week back",
  },
  {
    file: "apps/web/src/lib/calendar/slot-offers.svelte.ts",
    endpoint: "/publications/{id}",
    count: 1,
    reason: "the draft just created from an idea, read once for the revision its new time needs",
  },
  {
    file: "apps/web/src/lib/video-editor/cloud/project-repository.ts",
    endpoint: "/video-projects/{id}/revisions/{revision}",
    count: 1,
    reason: "the version a person has open; a cache entry for each would retain whole timelines",
  },
  {
    file: "apps/web/src/lib/video-editor/cloud/project-repository.ts",
    endpoint: "/video-projects/{id}/conflicts/{conflict_id}",
    count: 1,
    reason: "the unsaved version a person has open, for the same reason",
  },
  {
    file: "apps/web/src/lib/media-upload-client.ts",
    endpoint: "/media/metadata",
    count: 1,
    reason: "bounded post-upload processing poll with caller-owned cancellation",
  },
  {
    file: "apps/web/src/lib/instance-backup.ts",
    endpoint: "/ready",
    count: 1,
    reason: "bounded post-restore restart poll with caller-owned cancellation",
  },
  {
    file: "apps/web/src/lib/post-builder/client.ts",
    endpoint: "/publication-builds/{id}",
    count: 1,
    reason: "bounded live build-status poll resumed from a persisted operation",
  },
  {
    file: "apps/web/src/lib/post-builder/client.ts",
    endpoint: "/publication-opportunities/discover/{id}",
    count: 1,
    reason: "bounded planning-run poll with caller-owned cancellation",
  },
  {
    file: "apps/mobile/src/components/native-telemetry-runtime.tsx",
    endpoint: "/telemetry/config",
    count: 1,
    reason:
      "bounded one-shot SDK privacy/runtime bootstrap, not render-path server state, matching the web telemetry boundary",
  },
  {
    file: "apps/web/src/lib/telemetry.ts",
    endpoint: "/telemetry/config",
    count: 1,
    reason: "one-shot runtime initialization applied to the telemetry module",
  },
  {
    file: "apps/web/src/lib/diagnostics-report.ts",
    endpoint: "/diagnostics/public-config",
    count: 1,
    reason: "one-shot privacy gate for uncaught-error reporting, not render-path server state",
  },
  {
    file: "apps/mobile/src/lib/composer/use-composer-delivery.ts",
    endpoint: "/posting-schedules/next-slot",
    count: 1,
    reason: "user-triggered current-slot lookup consumed immediately by the editor mutation",
  },
  {
    file: "apps/mobile/src/lib/server.ts",
    endpoint: "/ready",
    count: 1,
    reason: "one-shot probe of a candidate server before it becomes application state",
  },
  {
    file: "apps/web/src/lib/components/organization-audit-settings.svelte",
    endpoint: "/admin/audit-events/export.json",
    count: 1,
    reason: "user-triggered audit export download, not render-path state",
  },
  {
    file: "apps/web/src/lib/components/organization-audit-settings.svelte",
    endpoint: "/admin/audit-events/export.csv",
    count: 1,
    reason: "user-triggered audit export download, not render-path state",
  },
  {
    file: "apps/web/src/lib/components/organization-audit-settings.svelte",
    endpoint: "/organizations/{id}/audit-events/export.json",
    count: 1,
    reason: "user-triggered audit export download, not render-path state",
  },
  {
    file: "apps/web/src/lib/components/organization-audit-settings.svelte",
    endpoint: "/organizations/{id}/audit-events/export.csv",
    count: 1,
    reason: "user-triggered audit export download, not render-path state",
  },
  {
    file: "apps/web/src/lib/components/organization-delete-dialog.svelte",
    endpoint: "/organizations/{id}/deletion-preview",
    count: 1,
    reason: "one-shot deletion preview for the organization delete confirmation",
  },
  {
    file: "apps/web/src/lib/components/workspace-delete-dialog.svelte",
    endpoint: "/workspaces/{id}/deletion-preview",
    count: 1,
    reason: "one-shot deletion preview for the workspace delete confirmation",
  },
  {
    file: "apps/web/src/routes/accounts/callback/accounts-callback-page.svelte",
    endpoint: "/accounts/selections/{connection_id}",
    count: 1,
    reason: "OAuth callback one-shot load of the pending selection before app state exists",
  },
  {
    file: "apps/web/src/routes/checkout/+page.svelte",
    endpoint: "/billing/checkout/{attempt_id}",
    count: 1,
    reason: "checkout attempt lookup for the Paddle return flow, outside workspace state",
  },
  {
    file: "apps/web/src/routes/checkout/+page.svelte",
    endpoint: "/billing/checkout/{attempt_id}/return",
    count: 1,
    reason: "checkout return handling for the Paddle return flow, outside workspace state",
  },
  {
    file: "apps/web/src/routes/login/+page.svelte",
    endpoint: "/auth/oidc/discover",
    count: 1,
    reason: "OIDC discovery on login submit, before any session exists",
  },
  {
    file: "apps/web/src/routes/ownership-transfer/+page.svelte",
    endpoint: "/organization-ownership-transfers/resolve",
    count: 1,
    reason: "transfer-token resolve from the invitation link, before workspace state exists",
  },
  {
    file: "apps/web/src/lib/invitations.ts",
    endpoint: "/workspace-invitations/preview",
    count: 1,
    reason:
      "invitation-token preview for the invite, login and register pages, before any session or workspace state exists",
  },
  {
    file: "apps/web/src/lib/invitations.ts",
    endpoint: "/workspace-invitations/{id}/preview",
    count: 1,
    reason:
      "invitation-by-id preview for the signed-in invite confirmation page, before workspace state exists",
  },
];

const pairingReadAllowlist = [
  {
    file: "apps/web/src/routes/cli/authorize/cli-authorize-page.svelte",
    endpoint: "/cli/auth/session",
    count: 1,
    reason: "CLI pairing session poll, outside workspace query state",
  },
];

function allowlistKey(file, endpoint) {
  return `${file}\0${endpoint}`;
}

function directCentralBoundaryNames(sourceFile) {
  const names = new Set(["mobileQueryTransportRequest", "queryGET", "queryTransportRequest"]);

  function containsCentralBoundary(node, root) {
    let found = false;
    function visit(current) {
      if (found) return;
      if (current !== root && ts.isFunctionLike(current)) return;
      if (ts.isCallExpression(current)) {
        const expression = unwrapExpression(current.expression);
        if (ts.isIdentifier(expression) && names.has(expression.text)) {
          found = true;
          return;
        }
      }
      ts.forEachChild(current, visit);
    }
    visit(node);
    return found;
  }

  function visit(node) {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      node.body &&
      containsCentralBoundary(node.body, node)
    ) {
      names.add(node.name.text);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isFunctionLike(node.initializer) &&
      containsCentralBoundary(node.initializer, node.initializer)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return names;
}

function isCentralizedQueryRead(node, boundaryNames) {
  let current = node.parent;
  while (current) {
    if (ts.isCallExpression(current)) {
      const expression = unwrapExpression(current.expression);
      if (ts.isIdentifier(expression) && boundaryNames.has(expression.text)) return true;
    }
    current = current.parent;
  }
  return false;
}

function scriptSegments(file, source) {
  if (!file.endsWith(".svelte")) return [{ offset: 0, source }];

  const parsed = parse(source, { filename: file, modern: true });
  const segments = [parsed.module, parsed.instance].flatMap((script) =>
    script
      ? [
          {
            offset: script.content.start,
            source: source.slice(script.content.start, script.content.end),
          },
        ]
      : [],
  );

  const visited = new WeakSet();
  function collectMarkupExpressions(value) {
    if (!value || typeof value !== "object" || visited.has(value)) return;
    visited.add(value);
    if (
      value !== parsed.fragment &&
      value.loc &&
      Number.isInteger(value.start) &&
      Number.isInteger(value.end)
    ) {
      segments.push({
        offset: value.start,
        source: source.slice(value.start, value.end),
      });
      return;
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) {
        for (const item of child) collectMarkupExpressions(item);
      } else {
        collectMarkupExpressions(child);
      }
    }
  }

  collectMarkupExpressions(parsed.fragment);
  return segments.sort((left, right) => left.offset - right.offset);
}

function unwrapExpression(expression) {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function propertyName(expression) {
  const current = unwrapExpression(expression);
  if (ts.isPropertyAccessExpression(current)) return current.name.text;
  if (
    ts.isElementAccessExpression(current) &&
    current.argumentExpression &&
    (ts.isStringLiteral(current.argumentExpression) ||
      ts.isNoSubstitutionTemplateLiteral(current.argumentExpression))
  ) {
    return current.argumentExpression.text;
  }
  return null;
}

function callableName(expression) {
  const current = unwrapExpression(expression);
  return ts.isIdentifier(current) ? current.text : propertyName(current);
}

function isUpperGetReference(expression) {
  const current = unwrapExpression(expression);
  if (propertyName(current) === "GET") return true;
  if (!ts.isCallExpression(current) || propertyName(current.expression) !== "bind") return false;

  const bindTarget = unwrapExpression(current.expression);
  return ts.isPropertyAccessExpression(bindTarget) && isUpperGetReference(bindTarget.expression);
}

function isNativeFetchReference(expression) {
  const current = unwrapExpression(expression);
  if (ts.isIdentifier(current)) return current.text === "fetch";
  if (
    (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) &&
    propertyName(current) === "fetch"
  ) {
    const receiver = unwrapExpression(current.expression);
    return (
      ts.isIdentifier(receiver) &&
      (receiver.text === "globalThis" || receiver.text === "window" || receiver.text === "self")
    );
  }
  if (!ts.isCallExpression(current) || propertyName(current.expression) !== "bind") return false;

  const bindTarget = unwrapExpression(current.expression);
  return ts.isPropertyAccessExpression(bindTarget) && isNativeFetchReference(bindTarget.expression);
}

function collectSimpleAliases(sourceFile) {
  const typedGET = new Set();
  const rawFetch = new Set();

  function visit(node) {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      if (isUpperGetReference(node.initializer)) typedGET.add(node.name.text);
      if (isNativeFetchReference(node.initializer)) rawFetch.add(node.name.text);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      if (isUpperGetReference(node.right)) typedGET.add(node.left.text);
      if (isNativeFetchReference(node.right)) rawFetch.add(node.left.text);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return { rawFetch, typedGET };
}

function getCallKind(expression, aliases) {
  const current = unwrapExpression(expression);
  const name = propertyName(current);
  if (name === "GET") return "typed";
  if (name === "get") return "lowercase";
  if (isNativeFetchReference(current)) return "raw-fetch";
  if (!ts.isIdentifier(current)) return null;
  if (aliases.typedGET.has(current.text) || current.text === "GET") return "typed";
  if (aliases.rawFetch.has(current.text)) return "raw-fetch";
  if (current.text === "get") return "lowercase";
  return null;
}

function propertyAssignmentName(property) {
  if (!property.name) return null;
  if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    return property.name.text;
  return null;
}

function rawFetchIsRead(call) {
  const init = call.arguments[1];
  if (!init) return true;
  const current = unwrapExpression(init);
  if (!ts.isObjectLiteralExpression(current)) return true;

  for (const property of [...current.properties].reverse()) {
    if (ts.isSpreadAssignment(property)) return true;

    const name = propertyAssignmentName(property);
    if (name === null) {
      if (property.name && ts.isComputedPropertyName(property.name)) return true;
      continue;
    }
    if (name !== "method") continue;
    if (!ts.isPropertyAssignment(property)) return true;

    const method = unwrapExpression(property.initializer);
    if (!ts.isStringLiteral(method) && !ts.isNoSubstitutionTemplateLiteral(method)) return true;
    return !rawFetchMutationMethods.has(method.text.toUpperCase());
  }
  return true;
}

function dynamicPlaceholder(expression) {
  const current = unwrapExpression(expression);
  if (ts.isIdentifier(current)) return current.text;
  if (ts.isPropertyAccessExpression(current)) return current.name.text;
  if (ts.isCallExpression(current) && current.arguments[0]) {
    return dynamicPlaceholder(current.arguments[0]);
  }
  return "dynamic";
}

function literalPathPattern(expression) {
  const current = unwrapExpression(expression);
  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) {
    return current.text;
  }
  if (!ts.isTemplateExpression(current)) return null;

  let value = current.head.text;
  for (const span of current.templateSpans) {
    value += `{${dynamicPlaceholder(span.expression)}}${span.literal.text}`;
  }
  return value;
}

function normalizeRawAPIEndpoint(path, acceptsAPIHelperPath) {
  let endpoint = path;
  if (!acceptsAPIHelperPath) {
    const apiPrefixIndex = endpoint.indexOf("/api/v1");
    if (apiPrefixIndex < 0) return null;
    const apiPath = endpoint.slice(apiPrefixIndex);
    if (apiPath !== "/api/v1" && !apiPath.startsWith("/api/v1/")) return null;
    endpoint = apiPath.slice("/api/v1".length) || "/";
  }
  endpoint = endpoint.split(/[?#]/u, 1)[0];
  return endpoint.startsWith("/") ? endpoint : null;
}

function rawFetchEndpoint(call) {
  if (!rawFetchIsRead(call)) return null;
  const resource = call.arguments[0];
  if (!resource) return null;
  const current = unwrapExpression(resource);
  if (ts.isCallExpression(current) && callableName(current.expression) === "apiURL") {
    const path = current.arguments[0] ? literalPathPattern(current.arguments[0]) : null;
    return path ? normalizeRawAPIEndpoint(path, true) : null;
  }
  const path = literalPathPattern(current);
  return path ? normalizeRawAPIEndpoint(path, false) : null;
}

function endpointForCall(call, kind) {
  if (kind === "raw-fetch") return rawFetchEndpoint(call);
  const argument = call.arguments[0];
  if (argument && (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))) {
    return argument.text.startsWith("/") ? argument.text : null;
  }
  if (argument && ts.isTemplateExpression(argument)) {
    return argument.head.text.startsWith("/") ? "<dynamic>" : null;
  }
  return kind === "typed" ? "<dynamic>" : null;
}

function callsInSegment(file, repoPath, originalSource, segment, fileAliases, cached = null) {
  const sourceFile =
    cached?.sourceFile ??
    ts.createSourceFile(
      file,
      segment.source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
  const localAliases = cached?.aliases ?? collectSimpleAliases(sourceFile);
  const aliases = {
    typedGET: new Set([...localAliases.typedGET, ...fileAliases.typedGET]),
    rawFetch: new Set([...localAliases.rawFetch, ...fileAliases.rawFetch]),
  };
  const boundaryNames = directCentralBoundaryNames(sourceFile);
  const calls = [];

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const kind = getCallKind(node.expression, aliases);
      if (kind) {
        const endpoint = endpointForCall(node, kind);
        if (endpoint) {
          const index = segment.offset + node.getStart(sourceFile);
          calls.push({
            file: repoPath,
            endpoint,
            line: lineAt(originalSource, index),
            centralized: isCentralizedQueryRead(node, boundaryNames),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return calls;
}

function expectedCountMap(allowlist) {
  return new Map(
    allowlist.map(({ file, endpoint, count }) => [allowlistKey(file, endpoint), count]),
  );
}

function missingReads(allowlist, actualCounts) {
  return allowlist.flatMap(({ file, endpoint, count }) => {
    const actual = actualCounts.get(allowlistKey(file, endpoint)) ?? 0;
    return actual === count ? [] : [{ file, endpoint, expected: count, actual }];
  });
}

export function findImperativeQueryViolations(
  repoRoot,
  {
    roots = sourceRoots,
    allowlist = imperativeReadAllowlist,
    pairingAllowlist = pairingReadAllowlist,
  } = {},
) {
  const adapterCalls = [];
  const calls = [];
  for (const sourceRoot of roots) {
    const root = resolve(repoRoot, sourceRoot);
    for (const file of sourceFiles(root).sort()) {
      const repoPath = relative(repoRoot, file).replaceAll("\\", "/");
      // Tests never run as app reads; they exercise the transport and adapters
      // directly, so their fixture GETs must not count against the catalog.
      if (/\.test\.[jt]sx?$/u.test(repoPath)) {
        continue;
      }
      const source = readFileSync(file, "utf8");
      if (!hasCandidateRead(source)) {
        continue;
      }
      const scriptKind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
      const segments = scriptSegments(file, source);
      const fileAliases = { rawFetch: new Set(), typedGET: new Set() };
      const parsedSegments = new Map();
      for (const segment of segments) {
        if (!candidateAliasPattern.test(segment.source)) continue;
        const sourceFile = ts.createSourceFile(
          file,
          segment.source,
          ts.ScriptTarget.Latest,
          true,
          scriptKind,
        );
        const aliases = collectSimpleAliases(sourceFile);
        parsedSegments.set(segment, { sourceFile, aliases });
        for (const name of aliases.typedGET) fileAliases.typedGET.add(name);
        for (const name of aliases.rawFetch) fileAliases.rawFetch.add(name);
      }
      const aliasPattern = aliasReferencePattern(fileAliases);
      for (const segment of segments) {
        const cached = parsedSegments.get(segment) ?? null;
        if (!cached && !hasCandidateRead(segment.source) && !aliasPattern?.test(segment.source)) {
          continue;
        }
        const segmentCalls = callsInSegment(file, repoPath, source, segment, fileAliases, cached);
        if (isQueryAdapter(repoPath)) adapterCalls.push(...segmentCalls);
        else calls.push(...segmentCalls);
      }
    }
  }

  const expectedCounts = expectedCountMap(allowlist);
  const expectedPairingCounts = expectedCountMap(pairingAllowlist);
  const actualCounts = new Map();
  const violations = [];
  const pairingCalls = [];

  for (const call of calls) {
    const key = allowlistKey(call.file, call.endpoint);
    const actualCount = (actualCounts.get(key) ?? 0) + 1;
    actualCounts.set(key, actualCount);
    const expectedPairingCount = expectedPairingCounts.get(key) ?? 0;
    if (expectedPairingCount > 0) {
      pairingCalls.push(call);
      if (actualCount > expectedPairingCount) violations.push(call);
      continue;
    }
    if (actualCount > (expectedCounts.get(key) ?? 0)) violations.push(call);
  }

  return {
    adapterCalls,
    adapterViolations: adapterCalls.filter((call) => !call.centralized),
    calls,
    missing: missingReads(allowlist, actualCounts),
    pairingCalls,
    pairingMissing: missingReads(pairingAllowlist, actualCounts),
    violations,
  };
}

function printMissing(label, items) {
  if (items.length === 0) return;
  process.stderr.write(`query-migration: ${label} contract changed:\n`);
  for (const item of items) {
    process.stderr.write(
      `- ${item.file} ${item.endpoint}: expected ${item.expected}, found ${item.actual}\n`,
    );
  }
}

function main() {
  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const { adapterCalls, adapterViolations, missing, pairingCalls, pairingMissing, violations } =
    findImperativeQueryViolations(repoRoot);
  if (
    adapterViolations.length === 0 &&
    missing.length === 0 &&
    pairingMissing.length === 0 &&
    violations.length === 0
  ) {
    const imperativeCount = imperativeReadAllowlist.reduce((total, item) => total + item.count, 0);
    process.stdout.write(
      `query-migration: ${adapterCalls.length} Query adapter reads cross the central transport boundary; ${imperativeCount} intentional imperative app reads and ${pairingCalls.length} pairing read match their allowlists\n`,
    );
    return;
  }

  if (adapterViolations.length > 0) {
    process.stderr.write(
      `query-migration: ${adapterViolations.length} Query adapter reads bypass the central transport boundary:\n`,
    );
    for (const violation of adapterViolations) {
      process.stderr.write(`- ${violation.file}:${violation.line} ${violation.endpoint}\n`);
    }
  }

  if (violations.length > 0) {
    process.stderr.write(
      `query-migration: ${violations.length} cache-safe app reads still bypass the Query catalog:\n`,
    );
    for (const violation of violations) {
      process.stderr.write(`- ${violation.file}:${violation.line} ${violation.endpoint}\n`);
    }
  }
  printMissing("intentional imperative-read", missing);
  printMissing("pairing-read", pairingMissing);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
