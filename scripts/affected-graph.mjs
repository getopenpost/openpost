// Static import and Go package graphs for `check:fast`. They read source text
// and never load the app, so a scan of the workspace takes a fraction of a
// second. Anything they cannot follow throws, and the caller then runs the full
// preflight instead of guessing.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const sourceFile = /\.(?:svelte|css|[cm]?[jt]s)$/u;
const testFile = /\.(?:test|spec)\.[jt]s$/u;
const browserTestFile = /\.(?:svelte|browser)\.(?:test|spec)\.[jt]s$/u;
// Generated, installed or binary trees that hold no authored imports.
const skippedDirectories = new Set([
  ".svelte-kit",
  "__screenshots__",
  "dist",
  "node_modules",
  "paraglide",
  "static",
]);

// Any quoted path counts, not only import statements: tests also reach files
// through `new URL()` and module mocks. Tailwind's `@source` only scans for class
// names, which neither type checks nor unit tests read.
const quotedPath = /(["'`])((?:\.{1,2}\/|[#$]lib\/|@openpost\/)[^"'`\n]*)\1/gu;
const importStatement = /\b(?:from|import)\s*\(?\s*(["'])([^"'\n]+)\1/gu;
const typeImport =
  /\b(?:import|export)\s+type\s+(?:[\w$]+|\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)\s+from\s*(["'])([^"'\n]+)\1/gu;
const precedesImport = /(?:\bfrom|\bimport)\s*\(?\s*$/u;
const computedImport =
  /(?<![\w$.])import\(\s*(?:\/\*[^*]*\*\/\s*)?(?:`[^`]*\$\{|(?!import\.meta\.)[A-Za-z_$])/u;

// What only Vite, SvelteKit or Vitest provides.
const needsVite =
  /\$(?:app|env|service-worker)\b|lib\/paraglide|virtual:|import\.meta\.(?:env|glob|hot)|__OPENPOST_|\.svelte\b|["'][^"'\n]+\?(?:raw|url|worker|inline)\b/u;
const needsVitest = /\bvi\b|@vitest-environment|vitest-browser|\bexpect\.(?:poll|soft)\b/u;
// Application code may call a variable `vi`, so only a test file is searched for that name.
const helperNeedsVitest =
  /from\s*["']vitest["']|@vitest-environment|vitest-browser|\bexpect\.(?:poll|soft)\b/u;
const importsStyles = /["'][^"'\n]+\.css["']/u;

const directlyRelatedBrowserTests = 12;

function listFiles(root, directory, files) {
  for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!skippedDirectories.has(entry.name)) listFiles(root, file, files);
    } else {
      files.add(file);
    }
  }
}

function readPackages(root) {
  const packages = new Map();
  for (const entry of readdirSync(path.join(root, "packages"), { withFileTypes: true })) {
    const directory = `packages/${entry.name}`;
    const manifest = path.join(root, directory, "package.json");
    if (!entry.isDirectory() || !existsSync(manifest)) continue;
    const { name, exports } = JSON.parse(readFileSync(manifest, "utf8"));
    if (name) packages.set(name, { directory, exports: exports ?? {} });
  }
  return packages;
}

function exportTarget(exports, subpath) {
  const key = subpath ? `./${subpath}` : ".";
  let target = exports[key];
  let star = "";
  if (target === undefined) {
    const pattern = Object.keys(exports)
      .filter((candidate) => {
        const [before, after] = candidate.split("*");
        return after !== undefined && key.startsWith(before) && key.endsWith(after);
      })
      // As Node does: the longest prefix wins, then the longest pattern.
      .sort((a, b) => b.indexOf("*") - a.indexOf("*") || b.length - a.length)[0];
    if (!pattern) return null;
    const [before, after] = pattern.split("*");
    star = key.slice(before.length, key.length - after.length);
    target = exports[pattern];
  }
  if (target && typeof target === "object") {
    const authored = Object.values(target).find((value) => String(value).startsWith("./src/"));
    target = authored ?? target.svelte ?? target.default;
  }
  return typeof target === "string" ? target.slice(2).replaceAll("*", star) : null;
}

function existingFile(files, target) {
  const bare = target.replace(/\.js$/u, "");
  for (const candidate of [
    target,
    ...(bare === target
      ? [".ts", ".js", ".svelte.ts", ".d.ts", ".json"].map((extension) => target + extension)
      : [`${bare}.ts`, `${bare}.d.ts`]),
    `${target}/index.ts`,
    `${target}/index.js`,
  ]) {
    if (files.has(candidate)) return candidate;
  }
  return null;
}

/** The files a quoted path stands for, or null when it points at nothing in the workspace. */
function resolvePath(graph, from, quoted) {
  // Only a relative path depends on where in an app it is written.
  const key = quoted.startsWith(".")
    ? `${path.posix.dirname(from)}\n${quoted}`
    : `${from.split("/", 2).join("/")}\n${quoted}`;
  let targets = graph.resolved.get(key);
  if (targets === undefined) {
    targets = findTargets(graph, from, quoted);
    graph.resolved.set(key, targets);
  }
  return targets;
}

function findTargets(graph, from, quoted) {
  const specifier = quoted.replace(/\?.*$/u, "").replaceAll("\\\\", "\\");
  const owner = from.split("/").slice(0, 2).join("/");
  let target;
  if (/^[#$]lib\//u.test(specifier)) {
    // Marketing has no library of its own; its `#lib` is the web app's.
    const app = owner === "apps/marketing" ? "apps/web" : owner;
    target = `${app}/src/${specifier.slice(1)}`;
  } else if (specifier.startsWith("@openpost/web/")) {
    target = `apps/web/src/${specifier.slice("@openpost/web/".length)}`;
  } else if (specifier.startsWith("@openpost/")) {
    const [scope, name, ...rest] = specifier.split("/");
    const owned = graph.packages.get(`${scope}/${name}`);
    const exported = owned && exportTarget(owned.exports, rest.join("/"));
    if (!exported) return null;
    target = `${owned.directory}/${exported}`;
    if (exported.startsWith("dist/")) {
      const built = exported.slice("dist/".length);
      for (const source of ["src/lib", "src"]) {
        const file = existingFile(graph.files, `${owned.directory}/${source}/${built}`);
        if (file) return [file];
      }
      return null;
    }
  } else {
    target = path.posix.join(path.posix.dirname(from), specifier);
  }
  const file = existingFile(graph.files, target);
  if (file) return [file];
  if (/[*{]/u.test(target) && !target.includes("${")) {
    const glob = new Bun.Glob(target);
    const matches = [...graph.files].filter((candidate) => glob.match(candidate));
    if (matches.length) return matches;
  }
  // Assets, scripts and server fixtures exist but lie outside the scanned trees.
  return existsSync(path.join(graph.root, target)) ? [] : null;
}

/** Built or compiled files that a fresh checkout does not have yet. */
const generatedImport = /\/(?:paraglide|dist)\//u;

function readImports(graph, file, source) {
  const typeOnly = new Set();
  for (const match of source.matchAll(typeImport)) {
    typeOnly.add(match.index + match[0].length - match[2].length - 2);
  }
  const values = new Set();
  const all = new Set();
  for (const match of source.matchAll(quotedPath)) {
    const [, , specifier] = match;
    const before = source.slice(Math.max(0, match.index - 16), match.index);
    if (/@source\s+(?:not\s+)?$/u.test(before)) continue;
    if (specifier.endsWith("/$types")) {
      // Route types are generated from the files beside the importing one.
      const directory = `${path.posix.dirname(file)}/+`;
      for (const sibling of graph.files) {
        if (sibling.startsWith(directory) && /(?<!\.(?:test|spec))\.[jt]s$/u.test(sibling)) {
          all.add(sibling);
        }
      }
      continue;
    }
    const targets = resolvePath(graph, file, specifier);
    if (targets === null) {
      if (precedesImport.test(before) && !generatedImport.test(specifier)) {
        graph.unresolved.set(file, specifier);
      }
      continue;
    }
    for (const target of targets) {
      all.add(target);
      if (!typeOnly.has(match.index)) values.add(target);
    }
  }
  const installed = new Set();
  for (const [, , specifier] of source.matchAll(importStatement)) {
    if (
      /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/|$)/u.test(specifier) &&
      !specifier.startsWith("@openpost/")
    ) {
      installed.add(specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  if (computedImport.test(source)) graph.unresolved.set(file, "a computed import()");
  return { all, values, installed };
}

/**
 * Reads every import in the web app, the two sites and the shared packages.
 * Changed files join the graph even when they were deleted, so their former
 * importers are still found.
 */
export function scanImports(root, changedFiles = []) {
  const files = new Set();
  for (const directory of ["apps/web/src", "apps/marketing", "apps/ui-site", "packages"]) {
    listFiles(root, directory, files);
  }
  const deleted = new Set();
  for (const file of changedFiles) {
    if (!/^(?:apps\/(?:web\/src|marketing|ui-site)|packages)\//u.test(file) || files.has(file)) {
      continue;
    }
    files.add(file);
    deleted.add(file);
  }
  const graph = {
    root,
    files,
    changed: new Set(changedFiles),
    imports: new Map(),
    packages: readPackages(root),
    resolved: new Map(),
    sources: new Map(),
    unresolved: new Map(),
  };
  for (const file of files) {
    if (!sourceFile.test(file) || deleted.has(file)) continue;
    const source = readFileSync(path.join(root, file), "utf8");
    graph.sources.set(file, source);
    graph.imports.set(file, readImports(graph, file, source));
  }
  return graph;
}

function follow(start, next) {
  const distance = new Map(start.map((file) => [file, 0]));
  const queue = [...distance.keys()];
  for (const file of queue) {
    for (const target of next(file) ?? []) {
      if (distance.has(target)) continue;
      distance.set(target, distance.get(file) + 1);
      queue.push(target);
    }
  }
  return distance;
}

function requireResolved(graph, files) {
  for (const file of files) {
    const specifier = graph.unresolved.get(file);
    // A mistyped import in a changed file is for the type check to report.
    if (specifier && !graph.changed.has(file)) {
      throw new Error(`${file} imports ${specifier}, which cannot be followed`);
    }
  }
}

/** The web app files each public site compiles, including those it only takes types from. */
export function reachedWebFiles(root, graph = scanImports(root)) {
  const reached = (site) => {
    const start = [...graph.files].filter((file) => file.startsWith(`apps/${site}/`));
    if (!start.some((file) => sourceFile.test(file))) throw new Error(`apps/${site} has no source`);
    const files = [...follow(start, (file) => graph.imports.get(file)?.all).keys()];
    requireResolved(graph, files);
    return new Set([
      ...files.filter((file) => file.startsWith("apps/web/src/")),
      // Ambient declarations apply without being imported.
      ...[...graph.files].filter((file) => /^apps\/web\/src\/.*\.d\.ts$/u.test(file)),
    ]);
  };
  return { marketing: reached("marketing"), "ui-site": reached("ui-site") };
}

function reverseImports(graph, kind) {
  const importers = new Map();
  for (const [file, imports] of graph.imports) {
    for (const target of imports[kind]) {
      const list = importers.get(target);
      if (list) list.push(file);
      else importers.set(target, [file]);
    }
  }
  return importers;
}

function shipsSvelte(graph, name, known) {
  if (!known.has(name)) {
    let coupled = name === "svelte";
    const manifest = path.join(graph.root, "node_modules", name, "package.json");
    if (!coupled && existsSync(manifest)) {
      const { dependencies, peerDependencies, svelte } = JSON.parse(readFileSync(manifest, "utf8"));
      coupled = Boolean(svelte ?? dependencies?.svelte ?? peerDependencies?.svelte);
    }
    known.set(name, coupled);
  }
  return known.get(name);
}

/** Whether Bun can run a server test as is, without Vite's plugins or Vitest's own helpers. */
function runsInBun(graph, file, known) {
  if (needsVitest.test(graph.sources.get(file))) return false;
  for (const reached of follow([file], (from) => graph.imports.get(from)?.values).keys()) {
    if (reached.endsWith(".svelte") || /\.svelte\.[jt]s$/u.test(reached)) return false;
    const source = graph.sources.get(reached);
    if (source === undefined) continue;
    if (needsVite.test(source) || importsStyles.test(source)) return false;
    if (reached !== file && helperNeedsVitest.test(source)) return false;
    if (graph.unresolved.has(reached)) return false;
    for (const name of graph.imports.get(reached).installed) {
      if (shipsSvelte(graph, name, known)) return false;
    }
  }
  return true;
}

const stem = (file) => file.replace(/(?:\.svelte)?(?:\.(?:test|spec))?\.[a-z]+$/u, "");

/** The web app tests that load a changed file, sorted by what has to run them. */
export function relatedWebTests(changedFiles, root, graph = scanImports(root, changedFiles)) {
  // An import nobody can follow could lead to the change. Tests compute some on purpose.
  requireResolved(
    graph,
    [...graph.files].filter(
      (file) => /^(?:apps\/web|packages\/[^/]+)\/src\//u.test(file) && !testFile.test(file),
    ),
  );
  const importers = reverseImports(graph, "values");
  const changed = changedFiles.filter((file) => graph.files.has(file));
  const distance = follow(changed, (file) => importers.get(file));
  // The web app's server suite also runs the tests of the shared components.
  const isWebTest = (file) =>
    /^(?:apps\/web\/src|packages\/ui\/tests)\//u.test(file) && testFile.test(file);
  for (const [file, source] of graph.sources) {
    if (!isWebTest(file) || distance.has(file)) continue;
    // Some tests read a source file from disk by its path.
    const named = changed.some((target) => source.includes(target.replace(/^apps\/web\//u, "")));
    if (named) distance.set(file, 1);
  }

  const tests = [...distance.keys()]
    .filter((file) => isWebTest(file) && graph.sources.has(file))
    .sort();
  const browserTests = tests.filter((file) => browserTestFile.test(file));
  const stems = new Set(changed.map(stem));
  const nearest = (file) => (distance.get(file) === 0 ? 0 : stems.has(stem(file)) ? 1 : 2);
  const browser =
    browserTests.length > directlyRelatedBrowserTests
      ? browserTests
          .filter((file) => file.startsWith("apps/web/"))
          .filter((file) => nearest(file) < 2 || distance.get(file) === 1)
          .sort((a, b) => nearest(a) - nearest(b))
          .slice(0, directlyRelatedBrowserTests)
          .sort()
      : browserTests.filter((file) => file.startsWith("apps/web/"));

  const known = new Map();
  const serverTests = tests.filter((file) => !browserTestFile.test(file));
  const serverBunEligible = serverTests.filter((file) => runsInBun(graph, file, known));
  const inBun = new Set(serverBunEligible);
  return {
    serverBunEligible,
    serverVitest: serverTests.filter((file) => !inBun.has(file)),
    browser,
    browserOmittedCount: browserTests.length - browser.length,
    hasSvelteChanges: changedFiles.some((file) => file.endsWith(".svelte")),
  };
}

// `svelte-check` gives these files the types SvelteKit expects of them.
const conventionFile = /^apps\/web\/src\/(?:hooks(?:\.\w+)?\.[jt]s|params\/|.*\/\+[^/]+$)/u;
// Ambient declarations and global/module augmentations affect files that never import them.
const declarationFile = /\.d\.[cm]?ts$/u;
const ambientAugmentation = /\bdeclare\s+(?:global\b|module\s*["'])/u;
const reExportSyntax = /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s*["']/u;

/**
 * What `bun check` can type-check when only TypeScript changed: those files and
 * the ones that import them. It knows a `.svelte` import only as an untyped
 * component, so a file that imports one reports errors that are not there.
 * Returns null when a changed file needs `svelte-check`.
 */
export function fastTypecheck(changedFiles, root, graph = scanImports(root, changedFiles)) {
  const ambient = (file) =>
    declarationFile.test(file) || ambientAugmentation.test(graph.sources.get(file) ?? "");
  const reExports = (file) => reExportSyntax.test(graph.sources.get(file) ?? "");
  const plain = (file) =>
    graph.sources.has(file) &&
    /\.[cm]?[jt]s$/u.test(file) &&
    !ambient(file) &&
    !conventionFile.test(file) &&
    ![...graph.imports.get(file).all].some((target) => target.endsWith(".svelte"));
  const own = (file) => file.startsWith("apps/web/src/");
  // An empty list would read as "nothing left to check" and skip the types altogether.
  if (changedFiles.length === 0 || !changedFiles.every((file) => own(file) && plain(file))) {
    return null;
  }
  const importers = reverseImports(graph, "all");
  // Any transitive reverse importer that is an ambient declaration can break implicit
  // global consumers that never import the changed file or its re-export barrels.
  const reachable = new Set(changedFiles);
  for (const file of reachable) {
    for (const parent of importers.get(file) ?? []) {
      if (!own(parent) || reachable.has(parent)) continue;
      if (ambient(parent)) return null;
      reachable.add(parent);
    }
  }
  // Follow direct importers and keep expanding through re-export barrels so consumers
  // behind an index barrel are type-checked (or counted as unchecked).
  const direct = new Set();
  const expand = [...changedFiles];
  const expanded = new Set(changedFiles);
  for (const file of expand) {
    for (const parent of importers.get(file) ?? []) {
      if (!own(parent) || graph.changed.has(parent)) continue;
      direct.add(parent);
      if (reExports(parent) && !expanded.has(parent)) {
        expanded.add(parent);
        expand.push(parent);
      }
    }
  }
  const checked = [...direct].filter(plain);
  return {
    files: [...changedFiles, ...checked].sort(),
    uncheckedImporters: direct.size - checked.length,
  };
}

const goListFormat = [
  "{{with .Module}}{{.Path}}{{end}}",
  "{{.ImportPath}}",
  '{{join .Imports ","}}',
  '{{join .TestImports ","}},{{join .XTestImports ","}}',
].join("\t");

function listGoPackages(serverDir) {
  const result = spawnSync("go", ["list", "-e", "-tags", "dev", "-f", goListFormat, "./..."], {
    cwd: serverDir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`go list failed: ${(result.stderr || result.error?.message || "").trim()}`);
  }
  return result.stdout;
}

/**
 * Finds the Go packages that own the changed directories, the packages that
 * import them, and whether any of their tests can reach the test database.
 */
export function goReverseDependents(changedGoPkgs, serverDir, list = listGoPackages) {
  const packages = new Map();
  let moduleName = "";
  for (const line of list(serverDir).split("\n").filter(Boolean)) {
    const [module, importPath, imports, testImports] = line.split("\t");
    if (testImports === undefined) throw new Error(`go list printed ${JSON.stringify(line)}`);
    moduleName = module;
    const relative = importPath === module ? "." : `./${importPath.slice(module.length + 1)}`;
    packages.set(relative, {
      importPath,
      imports: imports.split(","),
      testImports: testImports.split(","),
    });
  }
  const selected = new Set();
  for (const directory of changedGoPkgs) {
    // SQL, templates and fixtures belong to the nearest package above them.
    let owner = directory;
    while (!packages.has(owner) && owner !== ".") {
      const parent = path.posix.dirname(owner);
      owner = parent === "." ? "." : `./${parent.replace(/^\.\//u, "")}`;
    }
    if (!packages.has(owner)) throw new Error(`no Go package owns ${directory}`);
    selected.add(owner);
  }

  const paths = new Set([
    ...[...selected].map((name) => packages.get(name).importPath),
    // The importers of a deleted package still name it.
    ...changedGoPkgs.map((directory) => path.posix.join(moduleName, directory)),
  ]);
  const reverse = [...packages]
    .filter(
      ([name, { imports, testImports }]) =>
        !selected.has(name) && [...imports, ...testImports].some((item) => paths.has(item)),
    )
    .map(([name]) => name);

  const byImportPath = new Map([...packages.values()].map((item) => [item.importPath, item]));
  const reached = follow(
    [...selected].flatMap((name) => {
      const { importPath, testImports } = packages.get(name);
      return [importPath, ...testImports];
    }),
    (item) => byImportPath.get(item)?.imports,
  );
  const needsDatabase = [...reached.keys()].some((item) => item.endsWith("/internal/testdb"));
  return { packages: [...selected].sort(), reverseDependents: reverse.sort(), needsDatabase };
}
