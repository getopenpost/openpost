// Addresses that come from networks, identity providers, other servers and
// imports must be checked before a browser opens them. This check rejects raw
// navigation outside the modules that do the checking.
//
// `goto` may receive only a fixed path, a path from a helper below, or a copy of
// the page's own address. A link may also hold a value this check cannot judge,
// as long as nothing says it is an address.
//
// It reads one file at a time and has no types, so it cannot see:
// - an address under another name, such as `post.target`, or passed to a
//   function or component under one;
// - what an imported function or object holds, beyond its name; an imported
//   constant is read where it is written;
// - an `href` inside a spread whose object is built in another file, except on
//   a plain `<a>`, where such a spread is rejected unless it holds the
//   component's own props;
// - a URL object that is given another host after it was copied from the page;
// - `window`, `location` or `open` reached through another variable;
// - addresses in `{@html}`, in `<link>`, in `src`, `action` and other
//   attributes, or in the mobile router.
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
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
  "apps/web/src/lib/web-address.ts",
  "apps/mobile/src/lib/open-link.ts",
]);
const skippedDirectories = ["node_modules", ".svelte-kit", "build", "dist", "paraglide"];
const testFile = /\.(?:test|spec)\.|\/tests?\//u;

const openers = new Set(["openURL", "openBrowserAsync", "openAuthSessionAsync"]);
/** Functions whose result is a checked web address or a path of our own, and where they live. */
const helpers = new Map([
  ["externalHref", ["#lib/leave-app.ts", "#lib/web-address.ts"]],
  ["fileHref", ["#lib/leave-app.ts"]],
  ["ownPath", ["#lib/leave-app.ts"]],
  ["resolveAppPath", ["#lib/app-path.ts"]],
  ["resolve", ["$app/paths"]],
  ["webAddress", ["@/lib/open-link"]],
]);
/** Names that say a value is an address. */
const addressName = /(?:url|uri|link|permalink|destination)$/iu;

const use = {
  navigation: "use navigateTo, openExternal or another helper from lib/leave-app.ts",
  opener: "use openLink or openInApp from lib/open-link.ts",
  router: "pass resolveAppPath, or ownPath from lib/leave-app.ts for an address made elsewhere",
  href: "wrap the address in externalHref, or resolveAppPath for a page of the app",
};

function unwrap(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isAwaitExpression(node)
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

/** The window's `location`, not a name this file gives to something else. */
function isLocation(node, find) {
  const value = unwrap(node);
  return lastName(value) === "location" && !(ts.isIdentifier(value) && find(value));
}

const assignments = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);

/** `location`, `location.href` or `location["href"]` on the left of an assignment. */
function isLocationTarget(node, find) {
  if (isLocation(node, find)) return true;
  return (
    (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
    lastName(node) === "href" &&
    isLocation(node.expression, find)
  );
}

const isScope = (node) =>
  ts.isSourceFile(node) ||
  ts.isBlock(node) ||
  ts.isCaseBlock(node) ||
  ts.isFunctionLike(node) ||
  ts.isForStatement(node) ||
  ts.isForOfStatement(node) ||
  ts.isForInStatement(node) ||
  ts.isCatchClause(node);

/**
 * What every name in a script stands for: `values` it is set from, the
 * `property` it was taken out of an object as, the `module` it is imported from
 * or the `callable` it is. Without any of them it comes from a caller.
 * `openModule` gives the names of another file, to read the constants in it.
 */
function readNames(sourceFile, { outer, openModule } = {}) {
  const scopes = new Map();
  const scopeOf = (node) => {
    while (node && !isScope(node)) node = node.parent;
    return node;
  };
  const declare = (name, node, binding) => {
    const scope = scopeOf(node);
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    scopes.get(scope).set(name, binding);
  };
  const find = (identifier) => {
    for (let node = identifier; node; node = node.parent ?? (node !== sourceFile && sourceFile)) {
      const binding = scopes.get(node)?.get(identifier.text);
      if (binding) return binding;
    }
    return outer?.(identifier.text);
  };
  const imports = (name, node, module, imported) => {
    const fixed = (strict) => {
      const names = openModule?.(module);
      const values = names?.(ts.factory.createIdentifier(imported))?.values;
      return values?.length === 1 && isChecked(values[0], names, strict);
    };
    declare(name, node, { module, imported, fixed });
  };
  const destructure = (pattern, node, source) => {
    if (!ts.isObjectBindingPattern(pattern) && !ts.isArrayBindingPattern(pattern)) return;
    const taken = [];
    for (const item of pattern.elements) {
      if (!ts.isBindingElement(item)) continue;
      const key = (item.propertyName ?? item.name).getText(sourceFile).replaceAll(/["']/gu, "");
      if (!ts.isIdentifier(item.name)) destructure(item.name, node);
      else if (item.dotDotDotToken)
        // A component's own props are checked where the component is used.
        declare(item.name.text, node, {
          withoutHref: taken.includes("href") || source?.getText(sourceFile) === "$props()",
        });
      else declare(item.name.text, node, { property: key });
      taken.push(key);
    }
  };
  const assigned = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const module = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (clause?.name) imports(clause.name.text, node, module, "default");
      const named = clause?.namedBindings;
      if (named && ts.isNamespaceImport(named)) imports(named.name.text, node, module, "*");
      if (named && ts.isNamedImports(named))
        for (const item of named.elements)
          imports(item.name.text, node, module, (item.propertyName ?? item.name).text);
    } else if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name))
        declare(node.name.text, node, node.initializer ? { values: [node.initializer] } : {});
      else destructure(node.name, node, node.initializer);
    } else if (ts.isParameter(node)) {
      if (ts.isIdentifier(node.name)) declare(node.name.text, node, {});
      else destructure(node.name, node);
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      declare(node.name.text, node.parent, { callable: node });
    } else if (
      ts.isBinaryExpression(node) &&
      assignments.has(node.operatorToken.kind) &&
      ts.isIdentifier(node.left)
    ) {
      assigned.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  for (const { left, right } of assigned) {
    const binding = find(left);
    if (binding?.values) binding.values.push(right);
    else if (binding && !binding.module && !binding.property) binding.values = [right];
  }
  return find;
}

const calls = (node, name) =>
  ts.isCallExpression(node) && node.expression.getText() === name ? node.arguments[0] : undefined;

/** The function an expression is or names, when it is in this file. */
function localFunction(node, find) {
  const value = unwrap(node);
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value;
  if (!ts.isIdentifier(value)) return undefined;
  const binding = find(value);
  if (binding?.callable) return binding.callable;
  return binding?.values?.length === 1 ? localFunction(binding.values[0], () => {}) : undefined;
}

/** Everything a function returns, without the functions inside it. */
function returned(callable) {
  if (!callable.body) return [];
  if (!ts.isBlock(callable.body)) return [callable.body];
  const values = [];
  const visit = (node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) values.push(node.expression);
    ts.forEachChild(node, visit);
  };
  visit(callable.body);
  return values;
}

/** The expressions a value comes from in this file, or undefined when that is somewhere else. */
function sources(node, find) {
  const derived = calls(node, "$derived") ?? calls(node, "$state") ?? calls(node, "$state.raw");
  if (derived) return [derived];
  const by = calls(node, "$derived.by");
  const callable = by
    ? localFunction(by, find)
    : ts.isCallExpression(node)
      ? localFunction(node.expression, find)
      : undefined;
  if (callable) return returned(callable);
  return ts.isIdentifier(node) ? find(node)?.values : undefined;
}

/** The `href` an object may carry: a list of expressions, or undefined when it cannot be known. */
function hrefsOf(expression, find, seen = new Set()) {
  const node = unwrap(expression);
  if (seen.has(node)) return [];
  seen.add(node);
  const all = (values) => {
    const found = values.map((value) => hrefsOf(value, find, seen));
    return found.includes(undefined) ? undefined : found.flat();
  };
  if (ts.isObjectLiteralExpression(node)) {
    let hrefs = [];
    for (const item of node.properties) {
      if (ts.isSpreadAssignment(item)) {
        const spread = all([item.expression]);
        if (!spread) return undefined;
        hrefs.push(...spread);
      } else if (item.name?.getText().replaceAll(/["']/gu, "") === "href") {
        hrefs = [ts.isShorthandPropertyAssignment(item) ? item.name : item.initializer];
      }
    }
    return hrefs;
  }
  if (ts.isConditionalExpression(node)) return all([node.whenTrue, node.whenFalse]);
  if (ts.isBinaryExpression(node))
    return node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ? all([node.right])
      : all([node.left, node.right]);
  if (ts.isIdentifier(node) && (node.text === "undefined" || find(node)?.withoutHref)) return [];
  const values = sources(node, find);
  return values && all(values);
}

const isPage = (node, find) => {
  const binding = ts.isIdentifier(node) ? find(node) : undefined;
  return binding?.imported === "page" && binding.module === "$app/state";
};

/** `page.url`, `location`, or a part of one that still names this server. */
function isOwnAddress(expression, find) {
  const node = unwrap(expression);
  if (isLocation(node, find)) return true;
  if (!ts.isPropertyAccessExpression(node)) return false;
  if (node.name.text === "href") return isOwnAddress(node.expression, find);
  return node.name.text === "url" && isPage(unwrap(node.expression), find);
}

const ownPathStart = /^(?:\/[^/\\]|[?#])/u;

/**
 * Whether an address is ours or was checked. `strict` is for the router, which
 * accepts nothing it cannot place. A link accepts a value it cannot place
 * unless its name says it is an address.
 */
function isChecked(expression, find, strict = false, seen = new Set()) {
  const node = unwrap(expression);
  // A value set from itself adds nothing new.
  if (seen.has(node)) return true;
  seen.add(node);
  const check = (value) => isChecked(value, find, strict, seen);
  if (isLiteral(node) || node.kind === ts.SyntaxKind.NullKeyword) return true;
  const fixedStart = (text) => text !== "" && (!strict || ownPathStart.test(text));
  if (ts.isTemplateExpression(node))
    return node.head.text === ""
      ? check(node.templateSpans[0].expression)
      : fixedStart(node.head.text);
  if (ts.isConditionalExpression(node)) return check(node.whenTrue) && check(node.whenFalse);
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return check(node.right);
    if (operator === ts.SyntaxKind.PlusToken) {
      const left = unwrap(node.left);
      return isLiteral(left) ? fixedStart(left.text) : check(left);
    }
    return check(node.left) && check(node.right);
  }
  if (isOwnAddress(node, find)) return true;
  if (ts.isNewExpression(node) && node.expression.getText() === "URL" && node.arguments?.length)
    return check(node.arguments[0]);
  if (ts.isIdentifier(node) && node.text === "undefined") return true;

  const name = lastName(node);
  const callee = ts.isCallExpression(node) ? unwrap(node.expression) : undefined;
  const binding = callee && ts.isIdentifier(callee) ? find(callee) : undefined;
  const helper = callee && helpers.get(binding?.imported ?? name);
  if (binding?.module && helper?.includes(binding.module)) return true;
  // A function that only borrows the name of a helper checks nothing.
  if (helper && name !== "resolve") return false;
  if (ts.isIdentifier(node) && find(node)?.fixed?.(strict)) return true;
  const values = sources(node, find);
  if (values) return (values.length > 0 || !strict) && values.every(check);

  if (callee && name === "String" && node.arguments.length === 1) return check(node.arguments[0]);
  if (callee && name === "toString" && ts.isPropertyAccessExpression(callee))
    return check(callee.expression);
  if (ts.isPropertyAccessExpression(node) && node.name.text === "href") {
    const from = unwrap(node.expression);
    const urls = sources(from, find) ?? [from];
    if (urls.every((url) => ts.isNewExpression(unwrap(url)))) return urls.every(check);
  }
  if (strict) return false;

  let root = node;
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isElementAccessExpression(root) ||
    ts.isCallExpression(root)
  )
    root = unwrap(root.expression);
  // The query, the route and the data of a page are chosen by whoever made the link to it.
  if (isPage(root, find)) return name === "pathname";
  const property = ts.isIdentifier(node) ? find(node)?.property : undefined;
  return !addressName.test(property ?? name);
}

function navigationIn(sourceFile, find) {
  const found = [];
  const report = (node, fix) => found.push({ index: node.getStart(sourceFile), fix });
  const visit = (node) => {
    if (
      ts.isBinaryExpression(node) &&
      assignments.has(node.operatorToken.kind) &&
      isLocationTarget(node.left, find)
    ) {
      report(node, use.navigation);
    } else if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      const name = lastName(callee);
      const target =
        ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)
          ? callee.expression
          : undefined;
      const binding = ts.isIdentifier(callee) ? find(callee) : undefined;
      const [address] = node.arguments;
      if (target && isLocation(target, find) && (name === "assign" || name === "replace")) {
        report(node, use.navigation);
      } else if (
        name === "open" &&
        (target
          ? /^(?:window|globalThis|self)$/u.test(unwrap(target).getText(sourceFile))
          : ts.isIdentifier(callee) && !binding) &&
        address &&
        !isLiteral(address)
      ) {
        report(node, use.navigation);
      } else if (openers.has(name) && address && !isLiteral(address)) {
        report(node, use.opener);
      } else if (
        binding?.module === "$app/navigation" &&
        binding.imported === "goto" &&
        address &&
        !isChecked(address, find, true)
      ) {
        report(node, use.router);
      }
    } else if (
      ts.isJsxAttribute(node) &&
      node.name.getText(sourceFile) === "href" &&
      node.initializer &&
      ts.isJsxExpression(node.initializer) &&
      node.initializer.expression &&
      !isChecked(node.initializer.expression, find)
    ) {
      report(node, use.opener);
    } else if (
      ts.isJsxSpreadAttribute(node) &&
      !(hrefsOf(node.expression, find) ?? []).every((href) => isChecked(href, find))
    ) {
      report(node, use.opener);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

const scriptFile = (name, source, kind = ts.ScriptKind.TS) =>
  ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, kind);

/** The expression between two offsets, with offsets that still match the file. */
function expressionAt(source, { start, end }) {
  const [statement] = scriptFile("expression.ts", `(${source.slice(start, end)})`).statements;
  return statement.expression;
}

/** The names a block of the template gives to what is inside it. */
function namesOfPattern(pattern, property) {
  if (!pattern) return [];
  if (pattern.type === "Identifier") return [[pattern.name, property ? { property } : {}]];
  if (pattern.type === "AssignmentPattern") return namesOfPattern(pattern.left, property);
  if (pattern.type === "ArrayPattern")
    return pattern.elements.flatMap((item) => namesOfPattern(item));
  if (pattern.type === "ObjectPattern")
    return pattern.properties.flatMap((item) =>
      item.type === "RestElement"
        ? namesOfPattern(item.argument)
        : namesOfPattern(item.value, item.key.name ?? item.key.value),
    );
  return [];
}

function inSvelte(file, source, openModule) {
  const found = [];
  const tree = parse(source, { modern: true, filename: file });
  let outer;
  // The module script first, because the page script reads its names.
  for (const script of [tree.module, tree.instance]) {
    if (!script) continue;
    const { start, end } = script.content;
    const sourceFile = scriptFile(file, source.slice(start, end));
    const find = readNames(sourceFile, { outer, openModule });
    for (const entry of navigationIn(sourceFile, find))
      found.push({ ...entry, index: entry.index + start });
    outer = (name) => find(ts.factory.createIdentifier(name));
  }

  const visit = (node, names) => {
    if (Array.isArray(node)) {
      // A constant is for everything beside it, also what comes before.
      const constants = new Map(names);
      for (const tag of node)
        if (tag?.type === "ConstTag")
          for (const { id, init } of tag.declaration.declarations)
            for (const [name, binding] of namesOfPattern(id))
              constants.set(
                name,
                id.type === "Identifier" ? { values: [expressionAt(source, init)] } : binding,
              );
      for (const child of node) visit(child, constants);
      return;
    }
    if (!node || typeof node !== "object") return;
    const inside = new Map(names);
    const patterns = [node.context, node.value, node.error, ...(node.parameters ?? [])];
    if (node.type === "EachBlock" || node.type === "SnippetBlock" || node.type === "AwaitBlock")
      for (const [name, binding] of patterns.flatMap((pattern) => namesOfPattern(pattern)))
        inside.set(name, binding);
    const lookUp = (name) => inside.get(name) ?? outer?.(name);
    const find = (identifier) => lookUp(identifier.text);

    if (node.type === "ExpressionTag" && node.expression) {
      const sourceFile = scriptFile(
        "expression.ts",
        source.slice(node.expression.start, node.expression.end),
      );
      for (const entry of navigationIn(sourceFile, readNames(sourceFile, { outer: lookUp })))
        found.push({ ...entry, index: entry.index + node.expression.start });
    }
    const isHeadLink = node.type === "RegularElement" && node.name === "link";
    for (const [position, attribute] of (node.attributes ?? []).entries()) {
      if (
        attribute.type === "Attribute" &&
        attribute.name === "href" &&
        attribute.value !== true &&
        !isHeadLink
      ) {
        const [first] = [attribute.value].flat();
        if (
          first.type === "ExpressionTag" &&
          !isChecked(expressionAt(source, first.expression), find)
        )
          found.push({ index: attribute.start, fix: use.href });
      } else if (attribute.type === "SpreadAttribute") {
        const replaced = node.attributes
          .slice(position + 1)
          .some((later) => later.type === "Attribute" && later.name === "href");
        const hrefs = replaced ? [] : hrefsOf(expressionAt(source, attribute.expression), find);
        const isLink = node.type === "RegularElement" && node.name === "a";
        if (hrefs ? !hrefs.every((href) => isChecked(href, find)) : isLink)
          found.push({ index: attribute.start, fix: use.href });
      }
    }
    for (const [key, child] of Object.entries(node)) if (key !== "parent") visit(child, inside);
  };
  visit(tree.fragment, new Map());
  return found;
}

/** Every raw navigation in one file, as line numbers with the fix. */
export function findRawNavigation(file, source, openModule) {
  const extension = extname(file);
  if (extension === ".svelte") return toLines(source, inSvelte(file, source, openModule));
  const kind = extension === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = scriptFile(file, source, kind);
  return toLines(source, navigationIn(sourceFile, readNames(sourceFile, { openModule })));
}

const toLines = (source, found) =>
  found.map(({ index, fix }) => ({ line: lineAt(source, index), fix }));

/** Reads the names of the modules a file imports by a relative path or from the web library. */
export function moduleReader(repoRoot) {
  const opened = new Map();
  const readerFor = (file) => (module) => {
    if (!/^(?:\.|#lib\/)/u.test(module)) return undefined;
    const path = module.startsWith("#lib/")
      ? resolve(repoRoot, "apps/web/src/lib", module.slice("#lib/".length))
      : resolve(dirname(file), module);
    const found = [path, `${path}.ts`, `${path}.js`].find(
      (candidatePath) => /\.[jt]s$/u.test(candidatePath) && existsSync(candidatePath),
    );
    if (!found) return undefined;
    if (!opened.has(found))
      opened.set(
        found,
        readNames(scriptFile(found, readFileSync(found, "utf8")), { openModule: readerFor(found) }),
      );
    return opened.get(found);
  };
  return readerFor;
}

const candidate =
  /\blocation\b|\bopen\b|\bhref\b|\bgoto\b|<a\b|openURL|openBrowserAsync|openAuthSessionAsync/u;

function main() {
  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const readerFor = moduleReader(repoRoot);
  let count = 0;
  for (const root of sourceRoots) {
    for (const path of sourceFiles(resolve(repoRoot, root), {
      skipDirectoryNames: skippedDirectories,
    })) {
      const file = relative(repoRoot, path).replaceAll("\\", "/");
      if (navigationOwners.has(file) || testFile.test(file)) continue;
      const source = readFileSync(path, "utf8");
      if (!candidate.test(source)) continue;
      for (const { line, fix } of findRawNavigation(file, source, readerFor(path))) {
        process.stderr.write(`- ${file}:${line} ${fix}\n`);
        count += 1;
      }
    }
  }
  if (count > 0) process.exitCode = 1;
  else process.stdout.write("navigation: every address is checked before a browser opens it\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
