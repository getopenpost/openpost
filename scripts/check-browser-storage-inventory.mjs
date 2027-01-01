import ts from "typescript";
import { syncSignOutStorage } from "./generate-sign-out-storage.mjs";
import { readFileSync, readdirSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const inventoryPath = join(repositoryRoot, "packages/legal-policy/src/privacy-inventory.json");
const sourceRoots = [
  "apps/web/src",
  "packages/editor-shared/src",
  "apps/marketing/src",
  "apps/docs/app",
  "apps/docs/components",
  "apps/docs/lib",
  "apps/server/internal",
];
const sourceFiles = ["apps/web/vite.config.ts", "apps/marketing/vite.config.ts"];
const sourceExtensions = new Set([".go", ".html", ".js", ".mjs", ".svelte", ".ts", ".tsx"]);

function isSourceFile(path) {
  const name = path.split("/").at(-1) ?? "";
  return (
    sourceExtensions.has(extname(path)) &&
    !name.endsWith(".d.ts") &&
    !name.endsWith("_test.go") &&
    !/(?:^|\.)(?:spec|test)\.[^.]+$/u.test(name) &&
    !path.includes("/.generated/") &&
    !path.includes("/paraglide/")
  );
}

const skippedDirectories = new Set([".svelte-kit", "build", "dist", "node_modules", "paraglide"]);
const literalDeclarationPattern =
  /\b(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(`(?:\\[\s\S]|[^`\\])*`|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*")/gu;
const groupedConstantsPattern = /\bconst\s*\(([\s\S]*?)\)/gu;
const groupedAssignmentPattern =
  /^\s*([A-Za-z_$][\w$]*)\s*=\s*(`(?:\\[\s\S]|[^`\\])*`|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*")/gmu;
const functionReturnPattern =
  /\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)(?:\s*:\s*[^{]+)?\s*\{\s*return\s+(`(?:\\[\s\S]|[^`\\])*`|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*")\s*;?\s*\}/gu;
const exportedConstNamePattern = /\bexport\s+const\s+([A-Za-z_$][\w$]*)\b/gu;
const importBlockPattern = /\bimport\s*\{([\s\S]*?)\}\s*from\s*["'][^"']+["']/gu;
const localStoragePattern = /(?:globalThis\.|window\.)?localStorage/u;
const sessionStoragePattern = /(?:globalThis\.|window\.)?sessionStorage/u;
const storageCandidatePattern =
  /getItem|setItem|removeItem|[lL]ocalStorage|[sS]essionStorage|KeptMap|writeIdeateDraft|OpfsScratch|idb|indexedDB|createObjectStore|caches|getDirectoryHandle|getFileHandle|cacheName|cookie|Cookie|KEYS|PREFIXES|_STORES/u;
const expressionSource =
  "(`(?:\\\\[\\s\\S]|[^`\\\\])*`|'(?:\\\\[\\s\\S]|[^'\\\\])*'|\"(?:\\\\[\\s\\S]|[^\"\\\\])*\"|[A-Za-z_$][\\w$]*(?:\\(\\))?)";
const cacheNamePattern = new RegExp(`\\bcacheName\\s*:\\s*${expressionSource}`, "gu");
const goCookiePattern = new RegExp(
  `\\bhttp\\s*\\.\\s*Cookie\\s*\\{[\\s\\S]{0,700}?\\bName\\s*:\\s*${expressionSource}`,
  "gu",
);
const staticPrefixArrayPattern =
  /\b(?:export\s+)?const\s+([A-Z][A-Z0-9_]*(?:KEYS|PREFIXES))\s*=\s*\[([^\]]+)\]/gsu;
const indexedDBStoresPattern =
  /\b(?:export\s+)?const\s+[A-Z][A-Z0-9_]*_STORES\s*=\s*\[([^\]]+)\]/gsu;
const quotedLiteralPattern = /'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"/gu;

function walk(relativeRoot) {
  const absoluteRoot = join(repositoryRoot, relativeRoot);
  const results = [];
  for (const entry of readdirSync(absoluteRoot, { withFileTypes: true })) {
    const absolute = join(absoluteRoot, entry.name);
    if (entry.isDirectory()) {
      if (skippedDirectories.has(entry.name)) continue;
      results.push(...walk(relative(repositoryRoot, absolute)));
    } else {
      const path = relative(repositoryRoot, absolute);
      if (isSourceFile(path)) results.push(path);
    }
  }
  return results;
}

function unescapeLiteral(value) {
  return value.replace(/\\([\\'"`])/gu, "$1");
}

function literalExpression(value) {
  const trimmed = value.trim();
  const quote = trimmed[0];
  if ((quote === '"' || quote === "'") && trimmed.at(-1) === quote) {
    return {
      identifier_kind: "exact",
      identifier: unescapeLiteral(trimmed.slice(1, -1)),
    };
  }
  return null;
}

function resolveTemplate(body, bindings) {
  let identifier = "";
  let cursor = 0;
  let dynamic = false;
  const interpolation = /\$\{([^}]+)\}/gu;
  for (const match of body.matchAll(interpolation)) {
    identifier += unescapeLiteral(body.slice(cursor, match.index));
    const expression = match[1].trim();
    const resolved = /^[A-Za-z_$][\w$]*$/u.test(expression) ? bindings.get(expression) : null;
    if (!resolved) {
      dynamic = true;
      break;
    }
    identifier += resolved.identifier;
    if (resolved.identifier_kind === "prefix") {
      dynamic = true;
      break;
    }
    cursor = match.index + match[0].length;
  }
  if (!dynamic) identifier += unescapeLiteral(body.slice(cursor));
  if (!identifier) return null;
  return {
    identifier_kind: dynamic ? "prefix" : "exact",
    identifier,
  };
}

function resolveExpression(value, bindings, functionReturns = new Map()) {
  const trimmed = value.trim();
  const literal = literalExpression(trimmed);
  if (literal) return literal;
  if (trimmed.startsWith("`") && trimmed.endsWith("`")) {
    return resolveTemplate(trimmed.slice(1, -1), bindings);
  }
  const functionCall = /^([A-Za-z_$][\w$]*)\(\)$/u.exec(trimmed);
  if (functionCall) return functionReturns.get(functionCall[1]) ?? null;
  if (/^[A-Za-z_$][\w$]*$/u.test(trimmed)) return bindings.get(trimmed) ?? null;
  return null;
}

function collectLocalBindings(source, seed = new Map()) {
  const bindings = new Map(seed);
  if (!source.includes("const")) return bindings;
  const declarations = [];
  for (const match of source.matchAll(literalDeclarationPattern)) {
    declarations.push([match[1], match[2]]);
  }
  for (const group of source.matchAll(groupedConstantsPattern)) {
    for (const match of group[1].matchAll(groupedAssignmentPattern)) {
      declarations.push([match[1], match[2]]);
    }
  }
  if (declarations.length === 0) return bindings;
  for (let pass = 0; pass < 3; pass += 1) {
    for (const [name, expression] of declarations) {
      const resolved = resolveExpression(expression, bindings);
      if (resolved) bindings.set(name, resolved);
    }
  }
  return bindings;
}

function collectFunctionReturns(source, bindings) {
  const returns = new Map();
  if (!source.includes("function")) return returns;
  for (const match of source.matchAll(functionReturnPattern)) {
    const resolved = resolveExpression(match[2], bindings);
    if (resolved) returns.set(match[1], resolved);
  }
  return returns;
}

function collectGlobalBindings(sources) {
  const candidates = new Map();
  for (const { source } of sources) {
    if (!source.includes("export const")) continue;
    const exportedNames = new Set(
      [...source.matchAll(exportedConstNamePattern)].map((match) => match[1]),
    );
    if (exportedNames.size === 0) continue;
    for (const [name, value] of collectLocalBindings(source)) {
      if (!exportedNames.has(name)) continue;
      if (!candidates.has(name)) candidates.set(name, new Map());
      candidates.get(name).set(`${value.identifier_kind}:${value.identifier}`, value);
    }
  }
  const globals = new Map();
  for (const [name, values] of candidates) {
    if (values.size === 1) globals.set(name, [...values.values()][0]);
  }
  return globals;
}

function collectImportedBindings(source, exportedBindings) {
  const imported = new Map();
  if (exportedBindings.size === 0 || !source.includes("import")) return imported;
  for (const match of source.matchAll(importBlockPattern)) {
    for (const rawSpecifier of match[1].split(",")) {
      const specifier = rawSpecifier.trim();
      if (!specifier || specifier.startsWith("type ")) continue;
      const binding = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/u.exec(specifier);
      if (!binding) continue;
      const value = exportedBindings.get(binding[1]);
      if (value) imported.set(binding[2] ?? binding[1], value);
    }
  }
  return imported;
}

function addDiscovery(discoveries, file, technology, resolved, line = 1) {
  if (!resolved?.identifier) return;
  discoveries.push({ file, line, technology, ...resolved });
}

function lineAt(source, index) {
  let line = 1;
  let pos = -1;
  while ((pos = source.indexOf("\n", pos + 1)) !== -1 && pos < index) {
    line += 1;
  }
  return line;
}

function storageTechnology(receiver, source) {
  if (receiver.endsWith("localStorage")) return "localStorage";
  if (receiver.endsWith("sessionStorage")) return "sessionStorage";
  const hasLocal = localStoragePattern.test(source);
  const hasSession = sessionStoragePattern.test(source);
  if (hasLocal !== hasSession) return hasLocal ? "localStorage" : "sessionStorage";
  return null;
}

// Narrow exceptions point at the delegated operation, never a whole source file.
const delegatedWrites = new Map([
  [
    "apps/web/src/lib/device-data.ts:indexedDB.open(name",
    "Cleanup only clears generated database and store names",
  ],
  [
    "apps/web/src/lib/post-builder/ideate-storage.ts:sessionStorage.setItem(key",
    "writeIdeateDraft callers supply the prefix",
  ],
  [
    "apps/web/src/lib/video-editor/media/opfs-cache.ts:current.getDirectoryHandle(safe(part)",
    "Nested below the checked cache root",
  ],
  [
    "apps/web/src/lib/video-editor/media/processing/render-support.ts:root.getDirectoryHandle(this.directory",
    "OpfsScratch constructor calls supply the root",
  ],

  [
    "apps/web/src/lib/safe-storage.ts:browserLocalStorage()?.setItem(key",
    "writeLocalStorage callers are checked",
  ],
  [
    "apps/web/src/lib/safe-storage.ts:browserSessionStorage()?.setItem(key",
    "writeSessionStorage callers are checked",
  ],
]);

function scanStorageWrites(source, file, discoveries, globals) {
  // Preserve offsets in Svelte and HTML. Parse the scripts as TypeScript, not the markup.
  const text = /\.(svelte|html)$/u.test(file)
    ? source.replace(/(<script\b[^>]*>)([\s\S]*?)<\/script>|[^<]+|</gu, (all, tag, body) =>
        tag ? " ".repeat(tag.length) + body + " ".repeat(9) : " ".repeat(all.length),
      )
    : source;
  const tree = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const scopes = new Map();
  const calls = [];
  const imports = new Map();
  const namespaces = new Set();
  function bind(node, name, value) {
    const field = name.startsWith("this.");
    const scope =
      ts.findAncestor(node.parent, (item) =>
        field
          ? ts.isClassLike(item)
          : ts.isBlock(item) || ts.isSourceFile(item) || ts.isFunctionLike(item),
      ) ?? tree;
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    scopes.get(scope).set(name, value);
  }
  function lookup(node, name = node?.getText()) {
    for (let cursor = node; cursor; cursor = cursor.parent) {
      const scope = scopes.get(cursor);
      if (scope?.has(name)) return scope.get(name);
    }
  }
  function visit(node) {
    if (ts.isImportSpecifier(node))
      imports.set(node.name.text, node.propertyName?.text ?? node.name.text);
    if (ts.isNamespaceImport(node) && node.parent.parent.moduleSpecifier.text === "idb-keyval")
      namespaces.add(node.name.text);
    if (ts.isVariableDeclaration(node) || ts.isParameter(node))
      bind(node, node.name.getText(), node.initializer ?? null);
    if (ts.isFunctionDeclaration(node) && node.name) bind(node, node.name.text, node);
    if (ts.isGetAccessorDeclaration(node) && node.body)
      bind(
        node,
        "this." + node.name.getText(),
        node.body.statements.find(ts.isReturnStatement)?.expression,
      );
    if (ts.isPropertyDeclaration(node) && node.initializer)
      bind(node, "this." + node.name.getText(), node.initializer);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (node.left.getText().startsWith("this.")) bind(node, node.left.getText(), node.right);
      calls.push(node);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  function unwrap(node) {
    while (
      node &&
      (ts.isAsExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isSatisfiesExpression(node) ||
        ts.isAwaitExpression(node))
    )
      node = node.expression;
    return node;
  }
  const exact = (identifier) => ({ identifier, identifier_kind: "exact" });
  const prefix = (identifier) => ({ identifier, identifier_kind: "prefix" });
  function resolve(input, depth = 0) {
    const node = unwrap(input);
    if (!node || depth > 10) return null;
    const next = (arg) => resolve(arg, depth + 1);
    if (ts.isStringLiteralLike(node)) return exact(node.text);
    if (
      ts.isConditionalExpression(node) &&
      ts.isStringLiteralLike(node.whenFalse) &&
      !node.whenFalse.text
    )
      return next(node.whenTrue);
    if (ts.isTemplateExpression(node)) {
      let name = node.head.text;
      for (const span of node.templateSpans) {
        const part = next(span.expression);
        name += part?.identifier ?? "";
        if (part?.identifier_kind !== "exact") return prefix(name);
        name += span.literal.text;
      }
      return exact(name);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const first = next(node.left);
      if (!first || first.identifier_kind === "prefix") return first;
      const last = next(node.right);
      return last?.identifier_kind === "exact"
        ? exact(first.identifier + last.identifier)
        : prefix(first.identifier + (last?.identifier ?? ""));
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.getText() === "$derived") return next(node.arguments[0]);
      const fn = lookup(node.expression);
      if (!fn?.body) return null;
      return next(
        ts.isBlock(fn.body) ? fn.body.statements.find(ts.isReturnStatement)?.expression : fn.body,
      );
    }
    const name = node.getText();
    const value = lookup(node);
    if (value !== undefined) return next(value);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const object = unwrap(lookup(node.expression));
      const member = node.name?.text ?? node.argumentExpression?.text;
      if (object && ts.isObjectLiteralExpression(object))
        return next(object.properties.find((item) => item.name?.text === member)?.initializer);
    }
    return globals.get(name);
  }
  for (const node of calls) {
    const line = lineAt(source, node.getStart());
    const report = (technology, key, required = true, resolved = resolve(key)) => {
      if (resolved?.identifier) {
        addDiscovery(
          discoveries,
          file,
          technology,
          { identifier: resolved.identifier, identifier_kind: resolved.identifier_kind },
          line,
        );
      } else if (required) {
        const call = node.expression?.getText() ?? node.left.getText();
        const operation = call + "(" + (key?.getText() ?? "");
        if (!delegatedWrites.has(file + ":" + operation)) {
          addDiscovery(
            discoveries,
            file,
            technology,
            { identifier_kind: "unresolved", identifier: operation },
            line,
          );
        }
      }
    };
    if (ts.isBinaryExpression(node)) {
      const left = node.left;
      if (!left.expression) continue;
      if (left.getText() === "document.cookie") {
        const cookie = resolve(node.right)?.identifier;
        report("cookie", node.right, true, cookie ? exact(cookie.split("=", 1)[0]) : null);
        continue;
      }
      const target = left.expression.getText().split(".").at(-1);
      if (target === "localStorage" || target === "sessionStorage")
        report(
          target,
          left.argumentExpression,
          true,
          left.name ? exact(left.name.text) : resolve(left.argumentExpression),
        );
      continue;
    }
    const method = node.expression;
    const name = imports.get(method.getText()) ?? method.name?.text ?? method.getText();
    const receiver = method.expression?.getText() ?? "";
    const [key, second, third] = node.arguments ?? [];
    if (name === "writeLocalStorage" || name === "writeSessionStorage")
      report(name === "writeLocalStorage" ? "localStorage" : "sessionStorage", key);
    else if (name === "writeIdeateDraft") report("sessionStorage", key);
    else if (name === "OpfsScratch" && ts.isNewExpression(node)) report("OPFS", key);
    else if (name === "KeptMap" && ts.isNewExpression(node))
      report("sessionStorage", second, true, globals.get("KeptMap") ?? null);
    else if (["setItem", "getItem", "removeItem"].includes(name)) {
      const area = storageTechnology(receiver, source);
      if (area || name === "setItem") report(area ?? "Storage", key, name === "setItem");
    } else if (
      (name === "open" && receiver.endsWith("indexedDB")) ||
      name === "createObjectStore" ||
      name === "openDB"
    )
      report("IndexedDB", key);
    else if (name === "open" && receiver.endsWith("caches")) report("Cache Storage", key);
    else if (name === "getDirectoryHandle" || name === "getFileHandle") {
      const root = lookup(method.expression)?.getText() ?? receiver;
      const isRoot =
        /\bgetDirectory(?:\?\.|\.call)?\s*\(/u.test(root) ||
        (receiver === "root" && lookup(method.expression) === undefined);
      if (isRoot || (name === "getDirectoryHandle" && resolve(key)?.identifier))
        report(
          "OPFS",
          key,
          isRoot && Boolean(second) && !/create:\s*false/u.test(second.getText()),
        );
    } else if (source.includes("idb-keyval") && name === "createStore") {
      report("IndexedDB", key);
      report("IndexedDB", second);
    } else if (
      source.includes("idb-keyval") &&
      ["set", "setMany", "update"].includes(name) &&
      (!receiver || namespaces.has(receiver))
    ) {
      const custom = name === "setMany" ? second : third;
      if (!custom) {
        report("IndexedDB", key, true, exact("keyval-store"));
        report("IndexedDB", key, true, exact("keyval"));
      } else if (
        !lookup(custom.expression ?? custom)
          ?.getText()
          .includes("createStore(") &&
        !custom.getText().startsWith("createStore(")
      )
        report("IndexedDB", custom, true, null);
    }
  }
}

export function extractBrowserStorageIdentifiers(
  source,
  file = "fixture.ts",
  globalBindings = new Map(),
) {
  if (!storageCandidatePattern.test(source)) return [];
  const discoveries = [];
  const bindings = collectLocalBindings(source, globalBindings);
  const functionReturns = collectFunctionReturns(source, bindings);

  if (!file.endsWith(".go")) {
    scanStorageWrites(source, file, discoveries, globalBindings);
  }

  if (source.includes("cacheName")) {
    for (const match of source.matchAll(cacheNamePattern)) {
      addDiscovery(
        discoveries,
        file,
        "Cache Storage",
        resolveExpression(match[1], bindings, functionReturns),
        lineAt(source, match.index),
      );
    }
  }

  if (source.includes("Cookie")) {
    for (const match of source.matchAll(goCookiePattern)) {
      addDiscovery(
        discoveries,
        file,
        "cookie",
        resolveExpression(match[1], bindings, functionReturns),
        lineAt(source, match.index),
      );
    }
  }

  if (source.includes("KEYS") || source.includes("PREFIXES")) {
    for (const match of source.matchAll(staticPrefixArrayPattern)) {
      const technology = storageTechnology("storage", source);
      if (!technology) continue;
      const values = match[2].match(quotedLiteralPattern) ?? [];
      for (const value of values) {
        const resolved = resolveExpression(value, bindings);
        addDiscovery(
          discoveries,
          file,
          technology,
          resolved && match[1].endsWith("PREFIXES")
            ? { ...resolved, identifier_kind: "prefix" }
            : resolved,
          lineAt(source, match.index),
        );
      }
    }
  }

  if (source.includes("_STORES")) {
    for (const match of source.matchAll(indexedDBStoresPattern)) {
      const values = match[1].match(quotedLiteralPattern) ?? [];
      for (const value of values) {
        addDiscovery(
          discoveries,
          file,
          "IndexedDB",
          resolveExpression(value, bindings),
          lineAt(source, match.index),
        );
      }
    }
  }

  const unique = new Map();
  for (const discovery of discoveries) {
    unique.set(
      `${discovery.file}:${discovery.technology}:${discovery.identifier_kind}:${discovery.identifier}`,
      discovery,
    );
  }
  return [...unique.values()];
}

function inventoryCovers(discovery, entry) {
  if (discovery.identifier_kind === "unresolved" || entry.technology !== discovery.technology)
    return false;
  if (entry.identifier_kind === "exact") {
    return discovery.identifier_kind === "exact" && entry.identifier === discovery.identifier;
  }
  return discovery.identifier.startsWith(entry.identifier);
}

export function findUndocumentedIdentifiers(discoveries, inventoryEntries) {
  return discoveries.filter(
    (discovery) => !inventoryEntries.some((entry) => inventoryCovers(discovery, entry)),
  );
}

export function checkBrowserStorageInventory(sources, inventoryEntries) {
  const exportedBindings = collectGlobalBindings(sources);
  const kept = sources.find(({ file }) => file.endsWith("/kept-map.svelte.ts"));
  const prefix =
    kept &&
    extractBrowserStorageIdentifiers(kept.source, kept.file).find(
      (item) => item.technology === "sessionStorage" && item.identifier_kind === "prefix",
    );
  const discoveries = sources.flatMap(({ file, source }) => {
    const importedBindings = collectImportedBindings(source, exportedBindings);
    if (prefix) importedBindings.set("KeptMap", prefix);
    return extractBrowserStorageIdentifiers(source, file, importedBindings);
  });
  return {
    discoveries,
    undocumented: findUndocumentedIdentifiers(discoveries, inventoryEntries),
  };
}

function main() {
  const files = [
    ...new Set([...sourceRoots.flatMap(walk), ...sourceFiles.filter(isSourceFile)]),
  ].sort();
  const sources = files.map((file) => ({
    file,
    source: readFileSync(join(repositoryRoot, file), "utf8"),
  }));
  const inventory = JSON.parse(readFileSync(inventoryPath, "utf8"));
  const { discoveries, undocumented } = checkBrowserStorageInventory(
    sources,
    inventory.browser_storage,
  );
  if (undocumented.length > 0) {
    console.error("Undocumented first-party browser storage identifiers:");
    for (const item of undocumented) {
      console.error(
        `- ${item.file}:${item.line} ${item.technology} ${item.identifier_kind} ${JSON.stringify(item.identifier)}`,
      );
    }
    console.error(
      "Add an exact or prefix entry to packages/legal-policy/src/privacy-inventory.json.",
    );
    process.exitCode = 1;
    return;
  }
  syncSignOutStorage(inventory.browser_storage, true);
  const patterns = new Set(
    discoveries.map(
      ({ technology, identifier_kind, identifier }) =>
        `${technology}:${identifier_kind}:${identifier}`,
    ),
  );
  console.log(
    `Browser storage inventory covers ${patterns.size} source-defined identifier patterns across ${discoveries.length} uses.`,
  );
}

if (import.meta.main) main();
