// Addresses that come from networks, identity providers, other servers and
// imports must be checked before a browser opens them. This check rejects raw
// navigation outside the modules that do the checking.
import { readFileSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse } from "svelte/compiler";
import ts from "typescript";

import { lineAt, sourceFiles } from "./check-query-shared.mjs";

const sourceRoots = [
  "apps/web/src",
  "apps/marketing/src",
  "apps/mobile/src",
  "packages/social-preview/src",
  "packages/ui/src",
];
const navigationOwners = new Set([
  "apps/web/src/lib/leave-app.ts",
  "apps/mobile/src/lib/open-link.ts",
]);
const skippedDirectories = ["node_modules", ".svelte-kit", "build", "dist", "paraglide"];
const testFile = /\.(?:test|spec)\.|\/tests?\//u;

const openers = new Set(["openURL", "openBrowserAsync", "openAuthSessionAsync"]);
/** Calls whose result is a checked web address or a path of our own. */
const checkedCalls = new Set([
  "externalHref",
  "fileHref",
  "webAddress",
  "resolve",
  "resolveAppPath",
]);
/** Names that say a value is an address. */
const addressName = /(?:url|uri|link|permalink|destination)$/iu;

const use = {
  navigation: "use navigateTo, openExternal or another helper from lib/leave-app.ts",
  opener: "use openLink or openInApp from lib/open-link.ts",
  href: "wrap the address in externalHref, or resolveAppPath for a page of the app",
};

function unwrap(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression;
  return node;
}

function isLiteral(node) {
  const value = unwrap(node);
  return ts.isStringLiteralLike(value);
}

/** The name an expression ends in: `a.b.url` is `url`, `link(x)` is `link`. */
function lastName(node) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node))
    return isLiteral(node.argumentExpression) ? node.argumentExpression.text : "";
  return ts.isCallExpression(node) ? lastName(node.expression) : "";
}

function isLocation(node, own) {
  const value = unwrap(node);
  return lastName(value) === "location" && !(ts.isIdentifier(value) && own.has("location"));
}

const assignments = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);

/** `location`, `location.href` or `location["href"]` on the left of an assignment. */
function isLocationTarget(node, own) {
  if (isLocation(node, own)) return true;
  return (
    (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
    lastName(node) === "href" &&
    isLocation(node.expression, own)
  );
}

/** The window names this file declares for itself, so a bare use is not the window's. */
function ownWindowNames(sourceFile, own = new Set()) {
  const visit = (node) => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isImportSpecifier(node) ||
        ts.isImportClause(node)) &&
      node.name &&
      ts.isIdentifier(node.name) &&
      (node.name.text === "open" || node.name.text === "location")
    )
      own.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return own;
}

function navigationIn(sourceFile, own = ownWindowNames(sourceFile)) {
  const found = [];
  const report = (node, fix) => found.push({ index: node.getStart(sourceFile), fix });
  const visit = (node) => {
    if (
      ts.isBinaryExpression(node) &&
      assignments.has(node.operatorToken.kind) &&
      isLocationTarget(node.left, own)
    ) {
      report(node, use.navigation);
    } else if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      const name = lastName(callee);
      const target = ts.isPropertyAccessExpression(callee) ? callee.expression : undefined;
      const [address] = node.arguments;
      if (target && isLocation(target, own) && (name === "assign" || name === "replace")) {
        report(node, use.navigation);
      } else if (
        name === "open" &&
        (target
          ? /^(?:window|globalThis|self)$/u.test(target.getText(sourceFile))
          : ts.isIdentifier(callee) && !own.has(name)) &&
        address &&
        !isLiteral(address)
      ) {
        report(node, use.navigation);
      } else if (openers.has(name) && address && !isLiteral(address)) {
        report(node, use.opener);
      }
    } else if (
      ts.isJsxAttribute(node) &&
      node.name.getText(sourceFile) === "href" &&
      node.initializer &&
      ts.isJsxExpression(node.initializer) &&
      node.initializer.expression &&
      !isChecked(node.initializer.expression, trustedNames(sourceFile))
    ) {
      report(node, use.opener);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** Names this file imports, or sets from a literal or a checked call. */
function trustedNames(sourceFile, trusted = new Set()) {
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.name) trusted.add(clause.name.text);
      const named = clause?.namedBindings;
      if (named && ts.isNamespaceImport(named)) trusted.add(named.name.text);
      if (named && ts.isNamedImports(named))
        for (const item of named.elements) trusted.add(item.name.text);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (isChecked(node.initializer, trusted)) trusted.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return trusted;
}

function isChecked(expression, trusted) {
  const node = unwrap(expression);
  if (isLiteral(node) || node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isTemplateExpression(node)) {
    // A template is ours when it starts with our text or with a name we trust.
    return node.head.text !== "" || isChecked(node.templateSpans[0].expression, trusted);
  }
  if (ts.isConditionalExpression(node))
    return isChecked(node.whenTrue, trusted) && isChecked(node.whenFalse, trusted);
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return isChecked(node.right, trusted);
    if (operator === ts.SyntaxKind.PlusToken) return isChecked(node.left, trusted);
    return isChecked(node.left, trusted) && isChecked(node.right, trusted);
  }
  if (ts.isCallExpression(node)) {
    const name = lastName(node);
    if (name === "$derived") return isChecked(node.arguments[0], trusted);
    return checkedCalls.has(name) || !addressName.test(name);
  }
  // Catalogues and constants imported by the page are our own text.
  let root = node;
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root))
    root = unwrap(root.expression);
  if (ts.isIdentifier(root) && trusted.has(root.text)) return true;
  const name = lastName(node);
  return name === "undefined" || !addressName.test(name);
}

const scriptFile = (name, source, kind = ts.ScriptKind.TS) =>
  ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, kind);

/** The expression between two offsets, with offsets that still match the file. */
function expressionAt(source, { start, end }) {
  const [statement] = scriptFile("expression.ts", `(${source.slice(start, end)})`).statements;
  return statement.expression;
}

function inSvelte(file, source) {
  const found = [];
  const tree = parse(source, { modern: true, filename: file });
  const trusted = new Set();
  const own = new Set();
  // The module script first, because the page script reads its names.
  for (const script of [tree.module, tree.instance]) {
    if (!script) continue;
    const { start, end } = script.content;
    const sourceFile = scriptFile(file, source.slice(start, end));
    trustedNames(sourceFile, trusted);
    ownWindowNames(sourceFile, own);
    for (const entry of navigationIn(sourceFile, own))
      found.push({ ...entry, index: entry.index + start });
  }
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    if (node.type === "ConstTag") {
      const [{ id, init }] = node.declaration.declarations;
      if (id.type === "Identifier") {
        if (isChecked(expressionAt(source, init), trusted)) trusted.add(id.name);
        else trusted.delete(id.name);
      }
    }
    if (node.type === "ExpressionTag" && node.expression) {
      for (const entry of navigationIn(
        scriptFile("expression.ts", source.slice(node.expression.start, node.expression.end)),
        own,
      ))
        found.push({ ...entry, index: entry.index + node.expression.start });
    }
    if (node.type === "Attribute" && node.name === "href" && node.value !== true) {
      const [first] = [node.value].flat();
      if (
        first.type === "ExpressionTag" &&
        !isChecked(expressionAt(source, first.expression), trusted)
      )
        found.push({ index: node.start, fix: use.href });
    }
    for (const [key, child] of Object.entries(node)) if (key !== "parent") visit(child);
  };
  visit(tree.fragment);
  return found;
}

/** Every raw navigation in one file, as line numbers with the fix. */
export function findRawNavigation(file, source) {
  const extension = extname(file);
  const found =
    extension === ".svelte"
      ? inSvelte(file, source)
      : navigationIn(
          scriptFile(file, source, extension === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS),
        );
  return found.map(({ index, fix }) => ({ line: lineAt(source, index), fix }));
}

const candidate = /\blocation\b|\bopen\s*\(|href=|openURL|openBrowserAsync|openAuthSessionAsync/u;

function main() {
  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
  let count = 0;
  for (const root of sourceRoots) {
    for (const path of sourceFiles(resolve(repoRoot, root), {
      skipDirectoryNames: skippedDirectories,
    })) {
      const file = relative(repoRoot, path).replaceAll("\\", "/");
      if (navigationOwners.has(file) || testFile.test(file)) continue;
      const source = readFileSync(path, "utf8");
      if (!candidate.test(source)) continue;
      for (const { line, fix } of findRawNavigation(file, source)) {
        process.stderr.write(`- ${file}:${line} ${fix}\n`);
        count += 1;
      }
    }
  }
  if (count > 0) process.exitCode = 1;
  else process.stdout.write("navigation: every address is checked before a browser opens it\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
