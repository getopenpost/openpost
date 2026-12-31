import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { parse } from "parse5";
import {
  docsSocialEntries,
  marketingRouteManifest,
} from "../../packages/social-images/src/index.js";
import {
  generateAgentSurface,
  productionProjections,
  renderOriginVaryHeaders,
} from "../../scripts/generate-agent-surfaces.mjs";

async function runCommand(root, command, arguments_, environment = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, arguments_, {
      cwd: root,
      env: { ...process.env, ...environment },
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${command} ${arguments_.join(" ")} exited ${code}`)),
    );
  });
}

let productionBuildPromise;
// Compare canonical artifacts with independent forced rebuilds, including cold
// marketing without generated application configuration. Keep CI headroom.
const productionBuildTestTimeoutMs = 900_000;
const prebuiltProductionArtifacts = process.env.OPENPOST_PUBLIC_ARTIFACTS_PREBUILT === "1";

// The CI marketing build applies a local analytics fixture when repository
// variables are unavailable to fork pull requests. The docs build does not.
// Prefixed values keep one job able to rebuild either surface with the exact
// environment that produced its downloadable artifact.
function marketingBuildEnvironment(environment = process.env) {
  const translated = {};
  for (const name of ["PROJECT_TOKEN", "API_HOST", "UI_HOST"]) {
    const value = environment[`OPENPOST_MARKETING_POSTHOG_${name}`];
    if (value !== undefined) translated[`VITE_POSTHOG_${name}`] = value;
  }
  return translated;
}

function hasDistinctMarketingBuildEnvironment(environment = process.env) {
  const translated = marketingBuildEnvironment(environment);
  return Object.entries(translated).some(([key, value]) => environment[key] !== value);
}

async function readTurboPublicBuildPlan(root) {
  const turboPlanDirectory = await mkdtemp(path.join(os.tmpdir(), "openpost-turbo-plan-"));
  const turboPlanPath = path.join(turboPlanDirectory, "plan.json");
  try {
    const turboDryRun = Bun.spawn({
      cmd: [
        path.join(root, "node_modules", ".bin", "turbo"),
        "run",
        "build",
        "--dry=json",
        "--filter=@openpost/site",
        "--filter=@openpost/docs",
      ],
      cwd: root,
      stdout: Bun.file(turboPlanPath),
      stderr: "pipe",
    });
    const [turboExitCode, turboStderr] = await Promise.all([
      turboDryRun.exited,
      new Response(turboDryRun.stderr).text(),
    ]);
    assert.equal(turboExitCode, 0, turboStderr);
    return JSON.parse(await readFile(turboPlanPath, "utf8"));
  } finally {
    await rm(turboPlanDirectory, { recursive: true, force: true });
  }
}

async function runPublicBuilds(root, { force = false, turboPlan } = {}) {
  const turboBinary = path.join(root, "node_modules", ".bin", "turbo");
  // Forced cold rebuild proofs must bypass cached reads and avoid writing
  // throwaway multi-hundred-MB `out/**` + `dist/**` archives to `.turbo/cache`.
  const cacheFlags = force ? ["--cache=local:,remote:"] : [];

  await runCommand(root, "bun", ["scripts/sync-docs-external.mjs"]);
  await runCommand(root, "bun", ["scripts/sync-docs-openapi.mjs"]);
  await runCommand(root, "bun", ["scripts/social-images/catalog.mjs", "--check"]);

  if (!hasDistinctMarketingBuildEnvironment()) {
    await runCommand(root, turboBinary, [
      "run",
      "build",
      ...cacheFlags,
      "--filter=@openpost/docs",
      "--filter=@openpost/site",
    ]);
    return;
  }

  // Distinct PR marketing/docs environments cannot share one Turbo invocation,
  // so derive every upstream task from Turbo's own graph (never hardcoding
  // package names and never pulling in excluded packages like `@openpost/web`)
  // and execute upstream dependencies once before running both builds in parallel.
  const plan = turboPlan ?? (await readTurboPublicBuildPlan(root));
  const surfaceTasks = new Set(["@openpost/docs#build", "@openpost/site#build"]);
  const upstreamByTask = new Map();
  for (const task of plan.tasks) {
    if (surfaceTasks.has(task.taskId) || task.command === "<NONEXISTENT>") continue;
    const packages = upstreamByTask.get(task.task) ?? [];
    if (!packages.includes(task.package)) packages.push(task.package);
    upstreamByTask.set(task.task, packages);
  }
  for (const [taskName, packages] of upstreamByTask) {
    await runCommand(root, turboBinary, [
      "run",
      taskName,
      ...cacheFlags,
      ...packages.map((pkg) => `--filter=${pkg}`),
    ]);
  }

  await Promise.all([
    runCommand(root, turboBinary, [
      "run",
      "build",
      "--only",
      ...cacheFlags,
      "--filter=@openpost/docs",
    ]),
    runCommand(
      root,
      turboBinary,
      ["run", "build", "--only", ...cacheFlags, "--filter=@openpost/site"],
      marketingBuildEnvironment(),
    ),
  ]);
}

function ensureProductionBuilds(root, turboPlan) {
  productionBuildPromise ??= runPublicBuilds(root, { force: false, turboPlan });
  return productionBuildPromise;
}

async function requirePrebuiltProductionArtifacts(root) {
  for (const relativePath of ["apps/marketing/dist/_headers", "apps/docs/out/_headers"]) {
    await access(path.join(root, relativePath));
  }
}

async function fixtureDirectory() {
  return mkdtemp(path.join(os.tmpdir(), "openpost-agent-surface-"));
}

function headerRuleHas(contents, pathname, header) {
  const lines = contents.split("\n");
  for (let ruleIndex = 0; ruleIndex < lines.length; ruleIndex += 1) {
    const [prefix, suffix, ...rest] = lines[ruleIndex].split("*");
    if (rest.length > 0) continue;
    const matches =
      suffix === undefined
        ? lines[ruleIndex] === pathname
        : pathname.startsWith(prefix) &&
          pathname.endsWith(suffix) &&
          pathname.length >= prefix.length + suffix.length;
    if (!matches) continue;
    for (let index = ruleIndex + 1; index < lines.length && /^\s/u.test(lines[index]); index += 1) {
      if (lines[index].trim() === header) return true;
    }
  }
  return false;
}

test("origin Vary headers cover only canonical HTML and explicit Markdown within Pages limits", () => {
  const base = [
    "/",
    '  Link: </.well-known/api-catalog>; rel="api-catalog"',
    "  Vary: Accept",
    "/*.md",
    "  Content-Type: text/markdown; charset=utf-8",
    "  X-Robots-Tag: noindex",
    "  Vary: Accept",
    "/llms.txt",
    "  Content-Type: text/plain; charset=utf-8",
    "",
  ].join("\n");
  const pages = [{ canonical: "https://openpo.st/" }, { canonical: "https://openpo.st/features" }];
  const rendered = renderOriginVaryHeaders(base, pages);

  assert.ok(headerRuleHas(rendered, "/index.md", "Content-Type: text/markdown; charset=utf-8"));
  assert.ok(headerRuleHas(rendered, "/index.md", "Vary: Accept"));
  assert.ok(headerRuleHas(rendered, "/index.md", "X-Robots-Tag: noindex"));
  assert.match(rendered, /(?:^|\n)\/\n  Link: [^\n]+\n  Vary: Accept\n/u);
  assert.match(rendered, /<\/\.well-known\/api-catalog>; rel="api-catalog"/u);
  assert.equal((rendered.match(/^\/$/gmu) ?? []).length, 1);
  assert.match(rendered, /\n\/features\n  Vary: Accept\n/u);
  assert.doesNotMatch(rendered, /\/assets|\/unknown/u);
  assert.equal(renderOriginVaryHeaders(rendered, pages), rendered);

  assert.throws(
    () =>
      renderOriginVaryHeaders(
        base,
        Array.from({ length: 99 }, (_, index) => ({
          canonical: `https://openpo.st/page-${index}`,
        })),
      ),
    /uses 102 rules; Free limit is 100/u,
  );
});

test("origin Vary headers compact dense route namespaces before the Pages limit", () => {
  const base = [
    "/",
    "  Vary: Accept",
    "/*.md",
    "  Content-Type: text/markdown; charset=utf-8",
    "  Vary: Accept",
    "/llms.txt",
    "  Content-Type: text/plain; charset=utf-8",
    "",
  ].join("\n");
  const pages = [
    { canonical: "https://openpo.st/docs/" },
    ...Array.from({ length: 100 }, (_, index) => ({
      canonical: `https://openpo.st/docs/usage/page-${index}`,
    })),
  ];

  const rendered = renderOriginVaryHeaders(base, pages);

  assert.match(rendered, /(?:^|\n)\/docs\/\*\n  Vary: Accept\n/u);
  assert.doesNotMatch(rendered, /\/docs\/usage\/page-0\n/u);
  for (const page of pages) {
    assert.equal(headerRuleHas(rendered, new URL(page.canonical).pathname, "Vary: Accept"), true);
  }
  assert.equal(headerRuleHas(rendered, "/assets/app.js", "Vary: Accept"), false);
});

async function filesWithSuffix(directory, suffix, root = directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const pathname = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesWithSuffix(pathname, suffix, root)));
    else if (entry.isFile() && entry.name.endsWith(suffix)) {
      files.push(path.relative(root, pathname).split(path.sep).join("/"));
    }
  }
  return files.toSorted();
}

async function artifactSnapshot(directory, relativePaths) {
  return new Map(
    await Promise.all(
      relativePaths.map(async (relativePath) => [
        relativePath,
        await readFile(path.join(directory, relativePath)),
      ]),
    ),
  );
}

async function assertArtifactSnapshot(directory, snapshot) {
  for (const [relativePath, expected] of snapshot) {
    assert.deepEqual(
      await readFile(path.join(directory, relativePath)),
      expected,
      `${relativePath} changed when its surface was generated twice from identical sources`,
    );
  }
}

function deterministicAttributes(node) {
  return (node.attrs ?? [])
    .filter(
      ({ name }) =>
        name !== "data-svelte-h" &&
        !/^data-v-[0-9a-f]{8}(?:-s)?$/u.test(name) &&
        !(
          name === "style" &&
          node.tagName === "pre" &&
          (documentAttribute(node, "class") ?? "").split(/\s+/u).includes("shiki")
        ),
    )
    .map(({ name, value }) => [name, value])
    .toSorted(([left], [right]) => left.localeCompare(right));
}

function deterministicSemanticHTML(node) {
  if (node.nodeName === "#comment") {
    const comment = node.data.trim();
    const isFrameworkMarker =
      /^(?:|\$s\d+|\[-?\d*|\]|\|)$/u.test(comment) ||
      (/^[a-z0-9]{7}$/iu.test(comment) && /\d/u.test(comment));
    if (isFrameworkMarker) return undefined;
  }
  if (node.nodeName === "#comment") return { comment: node.data };
  if (node.tagName === "script") {
    const source = documentAttribute(node, "src") ?? "";
    const body = (node.childNodes ?? []).map((child) => child.value ?? "").join("");
    if (
      /\/(?:_app\/immutable|_next\/|assets\/app\.)/u.test(source) ||
      /(?:__sveltekit_|__VP_HASH_MAP__|self\.__next_f|globalThis\["TURBOPACK"\]|\/_app\/immutable\/)/u.test(
        body,
      )
    )
      return undefined;
  }
  if (
    node.tagName === "link" &&
    ["modulepreload", "preload", "stylesheet"].includes(documentAttribute(node, "rel")) &&
    /(?:\/_next\/|\/_app\/immutable\/|\/assets\/(?:app|chunks\/theme|style)[.-]|\/assets\/[^/]+\.lean\.js$)/u.test(
      documentAttribute(node, "href") ?? "",
    )
  )
    return undefined;
  if (node.nodeName === "#text") return { text: node.value };
  if (
    node.tagName === "pre" &&
    (documentAttribute(node, "class") ?? "").split(/\s+/u).includes("shiki")
  ) {
    return {
      node: node.tagName,
      attributes: deterministicAttributes(node),
      children: [{ text: documentText(node) }],
      templateContent: undefined,
    };
  }

  return {
    node: node.tagName ?? node.nodeName,
    attributes: deterministicAttributes(node),
    children: (node.childNodes ?? [])
      .map(deterministicSemanticHTML)
      .filter((child) => child !== undefined),
    templateContent: node.content ? deterministicSemanticHTML(node.content) : undefined,
  };
}

async function mapWithConcurrency(items, concurrency, fn) {
  if (items.length === 0) return [];
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}

// Next.js static export HTML carries ~650 KiB of RSC payload scripts per page
// that `deterministicSemanticHTML` and `productionHTMLContract` ignore. Strip
// only those framework runtime script bodies via Bun's native HTML5 tokenizer
// before handing the document to parse5 while keeping maintained scripts intact.
function stripIgnoredFrameworkScripts(html) {
  if (typeof HTMLRewriter !== "function") return html;
  let state = null;
  return new HTMLRewriter()
    .on("script", {
      element(el) {
        const src = el.getAttribute("src") ?? "";
        if (src || el.selfClosing) {
          state = null;
          return;
        }
        state = { decided: false, ignored: false, buffered: "" };
        el.onEndTag(() => {
          state = null;
        });
      },
      text(chunk) {
        if (!state) return;
        if (state.ignored) {
          chunk.remove();
          return;
        }
        if (state.decided) return;
        state.buffered += chunk.text;
        const trimmed = state.buffered.trimStart();
        if (
          /^(?:self\.__next_f\.push\(|\(globalThis\["TURBOPACK"\]|window\.__VP_HASH_MAP__=)/u.test(
            trimmed,
          )
        ) {
          state.decided = true;
          state.ignored = true;
          chunk.replace("self.__next_f", { html: true });
          return;
        }
        if (trimmed.length >= 40 || chunk.lastInTextNode) {
          state.decided = true;
          if (state.buffered !== chunk.text) chunk.replace(state.buffered, { html: true });
        } else {
          chunk.remove();
        }
      },
    })
    .transform(html);
}

function hasNoindexRobotsMeta(html) {
  const checkWithParse5 = () => {
    const head = documentDescendants(parse(html)).find((node) => node.tagName === "head");
    return documentDescendants(head ?? { childNodes: [] }).some((node) => {
      if (node.tagName !== "meta") return false;
      const name = documentAttribute(node, "name")?.toLowerCase();
      const content = documentAttribute(node, "content") ?? "";
      return name === "robots" && /\bnoindex\b/iu.test(content);
    });
  };
  if (typeof HTMLRewriter !== "function") return checkWithParse5();

  let headDepth = 0;
  let sawHead = false;
  let fallback = false;
  let hasNoindex = false;
  new HTMLRewriter()
    .on("head", {
      element(el) {
        sawHead = true;
        if (el.selfClosing) {
          fallback = true;
          return;
        }
        headDepth += 1;
        el.onEndTag(() => {
          headDepth -= 1;
        });
      },
    })
    .on("template", {
      element() {
        if (headDepth > 0) fallback = true;
      },
    })
    .on("meta", {
      element(el) {
        if (headDepth === 0) return;
        const name = el.getAttribute("name")?.toLowerCase();
        const content = el.getAttribute("content") ?? "";
        if (name === "robots" && /\bnoindex\b/iu.test(content)) hasNoindex = true;
      },
    })
    .transform(html);
  return fallback || !sawHead || headDepth !== 0 ? checkWithParse5() : hasNoindex;
}

function parseForHTMLContract(html) {
  return parse(stripIgnoredFrameworkScripts(html));
}

async function semanticHTMLSnapshot(directory, relativePaths) {
  return new Map(
    await mapWithConcurrency(relativePaths, 16, async (relativePath) => {
      const document = parseForHTMLContract(
        await readFile(path.join(directory, relativePath), "utf8"),
      );
      return [relativePath, deterministicSemanticHTML(document)];
    }),
  );
}

test("semantic HTML determinism retains maintained documents and ignores only framework runtime hashes", () => {
  const normalize = (source) => deterministicSemanticHTML(parseForHTMLContract(source));
  const maintained = `<!doctype html><html><head>
    <link rel="stylesheet" href="/maintained.css">
    <style>.notice { color: red; }</style>
    <script type="application/ld+json">{"name":"OpenPost"}</script>
  </head><body data-v-owner="maintained"><!-- maintained note --><!--license--><!--[owner note]--><!-- <script>self.__next_f.push([1,"kept comment"])</script> --><svg><script /><g id="svg-ok"></g></svg><template><p>Maintained fallback</p></template><span style="color: red">Maintained style</span></body></html>`;
  for (const [kind, changed] of [
    ["linked stylesheet", maintained.replace("/maintained.css", "/changed.css")],
    ["inline style", maintained.replace("color: red", "color: blue")],
    ["inline style attribute", maintained.replace('style="color: red"', 'style="color: blue"')],
    ["JSON-LD", maintained.replace('"OpenPost"', '"Changed"')],
    ["maintained comment", maintained.replace("maintained note", "changed note")],
    [
      "comment containing framework script text",
      maintained.replace("kept comment", "changed comment"),
    ],
    ["seven-character comment", maintained.replace("license", "credits")],
    ["bracketed comment", maintained.replace("owner note", "reviewed note")],
    ["maintained data attribute", maintained.replace("data-v-owner", "data-v-reviewer")],
    ["template fallback", maintained.replace("Maintained fallback", "Changed fallback")],
  ]) {
    assert.notDeepEqual(
      normalize(changed),
      normalize(maintained),
      `${kind} drift must be detected`,
    );
  }

  const frameworkBuildA = `${maintained}<link rel="stylesheet" href="/_app/immutable/assets/0.A.css">
    <link rel="modulepreload" href="/assets/chunks/theme.A.js">
    <link rel="modulepreload" href="/assets/cli_posting.md.A.lean.js">
    <!--12qhfyh--><!--$s1--><!--[0--><p data-v-0394ad82>Runtime scoped</p>
    <pre class="shiki vp-code" style="--shiki-light:#24292E;--shiki-dark:#E1E4E8"><code><span style="--shiki-light:#005CC5;--shiki-dark:#79B8FF">accounts</span><span style="--shiki-light:#24292E;--shiki-dark:#E1E4E8">: x,linkedin</span></code></pre>
    <link rel="stylesheet" href="/_next/static/chunks/A.css">
    <script src="/_next/static/chunks/A.js"></script>
    <script>self.__next_f.push([1,"A"])</script>
    <script>(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":["static/chunks/A.js"],"runtimeModuleIds":[494553]});</script>
    <script src="/assets/app.A.js"></script>
    <script>window.__VP_HASH_MAP__={"index.md":"A"}</script>`;
  const frameworkBuildB = `${maintained}<link rel="stylesheet" href="/_app/immutable/assets/0.B.css">
    <link rel="modulepreload" href="/assets/chunks/theme.B.js">
    <link rel="modulepreload" href="/assets/cli_posting.md.B.lean.js">
    <!--1cjcgu2--><!--$s2--><!--[7--><p data-v-a3976bdc>Runtime scoped</p>
    <pre class="shiki vp-code" style="--shiki-light:#6F42C1;--shiki-dark:#E1E4E8"><code><span style="--shiki-light:#22863A;--shiki-dark:#85E89D">accounts: x,linkedin</span></code></pre>
    <link rel="stylesheet" href="/_next/static/chunks/B.css">
    <script src="/_next/static/chunks/B.js"></script>
    <script>self.__next_f.push([1,"B"])</script>
    <script>(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":["static/chunks/B.js"],"runtimeModuleIds":[494553]});</script>
    <script src="/assets/app.B.js"></script>
    <script>window.__VP_HASH_MAP__={"index.md":"B"}</script>`;
  assert.deepEqual(normalize(frameworkBuildB), normalize(frameworkBuildA));
  assert.deepEqual(normalize(frameworkBuildA), deterministicSemanticHTML(parse(frameworkBuildA)));
  assert.equal(
    hasNoindexRobotsMeta(
      '<!doctype html><html><!-- <head></head> --><head><title>Using </head> tags</title><meta name="robots" content="noindex"></head><body></body></html>',
    ),
    true,
  );
  assert.equal(
    hasNoindexRobotsMeta(
      '<!doctype html><html><head><title>Using </head> tags</title></head><body><meta name="robots" content="noindex"></body></html>',
    ),
    false,
  );
});

function documentDescendants(node) {
  return [node, ...(node.childNodes ?? []).flatMap(documentDescendants)];
}

function documentAttribute(node, name) {
  return node.attrs?.find((attribute) => attribute.name === name)?.value;
}

function documentText(node) {
  if (node.nodeName === "#text") return node.value ?? "";
  if (
    [
      "button",
      "form",
      "input",
      "nav",
      "script",
      "select",
      "style",
      "template",
      "textarea",
    ].includes(node.tagName)
  )
    return "";
  return (node.childNodes ?? []).map(documentText).join("");
}

function productionHTMLContract(
  sourceOrDocument,
  { canonical, description: expectedDescription, title, home = false },
) {
  const document =
    typeof sourceOrDocument === "string"
      ? parseForHTMLContract(sourceOrDocument)
      : sourceOrDocument;
  const nodes = documentDescendants(document);
  const head = nodes.find((node) => node.tagName === "head");
  const headNodes = documentDescendants(head);
  const content = nodes.find(
    (node) =>
      node.tagName === "main" ||
      (home && documentAttribute(node, "class")?.split(/\s+/u).includes("VPHome")),
  );
  const contentNodes = documentDescendants(content);
  const canonicalLink = headNodes.find(
    (node) => node.tagName === "link" && documentAttribute(node, "rel") === "canonical",
  );
  const description = headNodes.find(
    (node) => node.tagName === "meta" && documentAttribute(node, "name") === "description",
  );
  const contentText = documentText(content).replace(/\s+/gu, " ").trim();
  const expectedSummary = expectedDescription.replace(/\s+/gu, " ").trim();
  const metadataDescription = documentAttribute(description, "content")
    ?.replace(/\s+/gu, " ")
    .trim();

  assert.equal(
    documentText(headNodes.find((node) => node.tagName === "title")),
    title,
    `${canonical} must keep its canonical title before hydration`,
  );
  assert.equal(
    metadataDescription,
    expectedSummary,
    `${canonical} must keep its owner-reviewed summary in HTML metadata before hydration`,
  );
  assert.equal(documentAttribute(canonicalLink, "href"), canonical);
  const headings = contentNodes.filter((node) => node.tagName === "h1");
  assert.equal(headings.length, 1, `${canonical} must expose one H1 before hydration`);
  assert.ok(
    documentText(headings[0]).replace(/\s+/gu, " ").trim(),
    `${canonical} must explain what the page is before hydration`,
  );
  assert.ok(
    contentNodes.filter(
      (node) =>
        ["dd", "li", "p", "td"].includes(node.tagName) &&
        documentText(node).replace(/\s+/gu, " ").trim().length >= 40,
    ).length >= 2,
    `${canonical} must visibly explain what the page provides before hydration`,
  );
  assert.ok(
    contentText.length >= 300,
    `${canonical} must provide substantive guidance and important limits before hydration`,
  );
  assert.ok(
    contentNodes.some(
      (node) =>
        node.tagName === "a" &&
        documentAttribute(node, "href") &&
        documentText(node).replace(/\s+/gu, " ").trim(),
    ),
    `${canonical} must provide a public continuation before hydration`,
  );
  return { headNodes };
}

function legalTextChunks(html) {
  const ignored = new Set(["script", "style", "nav", "button", "svg"]);
  function visit(node, excluded = false) {
    const attributes = new Map((node.attrs ?? []).map((entry) => [entry.name, entry.value]));
    const hidden =
      excluded ||
      ignored.has(node.tagName) ||
      attributes.get("aria-hidden") === "true" ||
      attributes.has("data-agent-exclude");
    if (node.nodeName === "#text" && !hidden) {
      const value = (node.value ?? "").replace(/\s+/gu, " ").trim();
      return value ? [value] : [];
    }
    return (node.childNodes ?? []).flatMap((child) => visit(child, hidden));
  }
  const document = parse(html);
  const nodes = [document];
  let main;
  while (nodes.length > 0 && !main) {
    const node = nodes.shift();
    if (node.tagName === "main") main = node;
    nodes.push(...(node.childNodes ?? []));
  }
  return visit(main ?? document);
}

function markdownPlainText(markdown) {
  return markdown
    .replace(/^<!--(?:(?!-->)[\s\S])*-->$/gmu, "")
    .replace(/!?(\[([^\]]+)\])\([^)]+\)/gu, "$2")
    .replace(/[*`]/gu, "")
    .replace(/^[#>|-]+\s*/gmu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function markdownOutsideFences(markdown) {
  let fenced = false;
  return markdown
    .split("\n")
    .filter((line) => {
      if (/^\s*(?:```|~~~)/u.test(line)) {
        fenced = !fenced;
        return false;
      }
      return !fenced;
    })
    .join("\n");
}

const marketingHTML = `<!doctype html>
<html><head>
<title>OpenPost - Social publishing</title>
<meta name="description" content="Create, adapt, and publish from one workspace.">
<link rel="canonical" href="https://openpo.st">
<link rel="alternate" type="text/markdown" href="https://openpo.st/index.md">
<link rel="alternate" type="text/plain" href="https://openpo.st/llms.txt">
</head><body><nav>Navigation noise</nav><main>
<h1>Publish everywhere</h1><p>Prepare one idea for every destination.</p>
<a href="/features">See the features</a><script>privateState = true</script>
</main></body></html>`;

test("marketing production projection emits deterministic homepage Markdown and discovery", async () => {
  const directory = await fixtureDirectory();
  const htmlPath = path.join(directory, "index.html");
  await writeFile(
    htmlPath,
    marketingHTML.replace(
      "</main>",
      '<a href="/"><h2>Read this page</h2><p>A linked card keeps its heading and description.</p><span>Open guide</span></a></main>',
    ),
  );

  const projection = {
    surface: "marketing",
    outputDirectory: directory,
    corpus: { title: "OpenPost product", surface: "marketing" },
    pages: [
      {
        sourcePath: htmlPath,
        outputPath: "index.md",
        route: {
          title: "OpenPost - Social publishing",
          description: "Create, adapt, and publish from one workspace.",
          canonical: "https://openpo.st",
          agentDiscovery: { membership: "primary" },
        },
      },
    ],
    knownCanonicalURLs: ["https://openpo.st/", "https://openpo.st/features"],
    discovery: {
      title: "OpenPost",
      description: "Create, adapt, and publish from one workspace.",
      whenToUse: ["Use OpenPost for destination-specific publishing."],
      whenNotToUse: ["Do not use OpenPost as a social network."],
      links: [
        {
          title: "OpenPost overview",
          description: "See the product workflow.",
          url: "https://openpo.st/index.md",
        },
      ],
    },
  };

  await generateAgentSurface(projection);
  const firstMarkdown = await readFile(path.join(directory, "index.md"), "utf8");
  const firstDiscovery = await readFile(path.join(directory, "llms.txt"), "utf8");
  const corpus = await readFile(path.join(directory, "llms-full.txt"), "utf8");
  assert.match(corpus, /Prepare one idea for every destination\./u);
  assert.match(firstMarkdown, /^## \[Read this page\]\(https:\/\/openpo\.st\/\)$/mu);
  assert.match(corpus, /\[Read this page\]\(https:\/\/openpo\.st\/index\.md\)/u);
  assert.match(corpus, /A linked card keeps its heading and description\./u);
  assert.doesNotMatch(corpus, /Navigation noise|privateState/u);
  const sitemap = await readFile(path.join(directory, "sitemap.md"), "utf8");
  assert.match(sitemap, /\[OpenPost - Social publishing\]\(https:\/\/openpo\.st\/index\.md\)/u);
  assert.match(sitemap, /Canonical: https:\/\/openpo\.st/u);
  await generateAgentSurface(projection);

  assert.equal(await readFile(path.join(directory, "index.md"), "utf8"), firstMarkdown);
  assert.equal(await readFile(path.join(directory, "llms.txt"), "utf8"), firstDiscovery);
  assert.match(firstMarkdown, /^<!-- Generated from the canonical OpenPost public page/m);
  assert.match(firstMarkdown, /^Title: OpenPost - Social publishing$/m);
  assert.match(firstMarkdown, /^Description: Create, adapt, and publish from one workspace\.$/m);
  assert.match(firstMarkdown, /^Canonical: https:\/\/openpo\.st\/$/m);
  assert.match(firstMarkdown, /^Source: \[https:\/\/openpo\.st\/\]/m);
  assert.equal((firstMarkdown.match(/^# /gm) ?? []).length, 1);
  assert.match(firstMarkdown, /^# Publish everywhere$/m);
  assert.match(firstMarkdown, /\[See the features\]\(https:\/\/openpo\.st\/features\)/);
  assert.doesNotMatch(firstMarkdown, /Navigation noise|privateState/);
  assert.match(firstDiscovery, /^# OpenPost$/m);
  assert.match(firstDiscovery, /^## When to use OpenPost$/m);
  assert.match(firstDiscovery, /Use OpenPost for destination-specific publishing\./u);
  assert.match(firstDiscovery, /^## When OpenPost is not a fit$/m);
  assert.match(firstDiscovery, /Do not use OpenPost as a social network\./u);
  assert.match(firstDiscovery, /\[OpenPost overview\]\(https:\/\/openpo\.st\/index\.md\)/);
});

test("marketing projection enforces the individual representation size ceiling", async () => {
  const directory = await fixtureDirectory();
  const htmlPath = path.join(directory, "index.html");
  await writeFile(
    htmlPath,
    marketingHTML.replace("Prepare one idea for every destination.", "A".repeat(256 * 1024)),
  );

  await assert.rejects(
    generateAgentSurface({
      surface: "marketing",
      outputDirectory: directory,
      pages: [{ sourcePath: htmlPath, outputPath: "index.md" }],
      discovery: { title: "OpenPost", description: "Overview.", links: [] },
    }),
    /https:\/\/openpo\.st\/: representation exceeds 256 KiB/u,
  );
});

test("documentation size exceptions require reviewed canonical metadata", async () => {
  const directory = await fixtureDirectory();
  const sourcePath = path.join(directory, "large.md.source");
  await writeFile(sourcePath, `# Large guide\n\n${"A".repeat(256 * 1024)}\n`);
  const page = {
    sourcePath,
    outputPath: "large.md",
    canonical: "https://openpo.st/docs/self-hosting/large-guide",
    title: "Large guide",
    description: "A deliberately large reviewed guide.",
  };
  const projection = {
    surface: "documentation",
    outputDirectory: directory,
    pages: [page],
    discovery: {
      title: "Documentation",
      description: "OpenPost documentation.",
      links: [],
    },
  };

  await assert.rejects(
    generateAgentSurface(projection),
    /large-guide: representation exceeds 256 KiB without a reviewed exception/u,
  );
  await assert.rejects(
    generateAgentSurface({
      ...projection,
      pages: [
        {
          ...page,
          catalog: {
            agentRepresentation: {
              membership: "ordinary",
              sizeException: { reviewed: false },
            },
          },
        },
      ],
    }),
    /large-guide: representation exceeds 256 KiB without a reviewed exception/u,
  );
  await generateAgentSurface({
    ...projection,
    pages: [
      {
        ...page,
        catalog: {
          agentRepresentation: {
            membership: "ordinary",
            sizeException: {
              reviewed: true,
              reason: "The guide is one maintained semantic unit.",
            },
          },
        },
      },
    ],
  });
  assert.ok(Buffer.byteLength(await readFile(path.join(directory, "large.md"))) > 256 * 1024);
});

test("marketing projection rejects rendered metadata that drifts from its canonical route", async () => {
  const directory = await fixtureDirectory();
  const htmlPath = path.join(directory, "index.html");
  await writeFile(htmlPath, marketingHTML);

  await assert.rejects(
    generateAgentSurface({
      surface: "marketing",
      outputDirectory: directory,
      pages: [
        {
          sourcePath: htmlPath,
          outputPath: "index.md",
          route: {
            path: "/",
            title: "Canonical OpenPost title",
            description: "Canonical OpenPost description.",
            canonical: "https://openpo.st/",
          },
        },
      ],
      discovery: { title: "OpenPost", description: "Overview.", links: [] },
    }),
    /https:\/\/openpo\.st\/: rendered title does not match canonical route metadata/u,
  );
});

test("marketing projection preserves tables and informative images with absolute URLs", async () => {
  const directory = await fixtureDirectory();
  const htmlPath = path.join(directory, "index.html");
  await writeFile(
    htmlPath,
    marketingHTML.replace(
      "<script>privateState = true</script>",
      `<table><thead><tr><th>Plan</th><th>Price</th></tr></thead>
<tbody><tr><td>Starter</td><td>$15</td></tr></tbody></table>
<ul>
  <li>One workspace</li>
  <li>Three accounts</li>
</ul>
<picture>
  <source srcset="/proof-dark.png" media="(prefers-color-scheme: dark)">
  <img src="/proof.png" alt="OpenPost publishing result">
</picture>
<img src="/decoration.svg" alt="">
<script>privateState = true</script>`,
    ),
  );

  await generateAgentSurface({
    surface: "marketing",
    outputDirectory: directory,
    pages: [{ sourcePath: htmlPath, outputPath: "index.md" }],
    discovery: { title: "OpenPost", description: "Overview.", links: [] },
  });
  const markdown = await readFile(path.join(directory, "index.md"), "utf8");
  assert.match(markdown, /\| Plan \| Price \|\n\| --- \| --- \|\n\| Starter \| \$15 \|/u);
  assert.match(markdown, /- One workspace\n- Three accounts/u);
  assert.match(markdown, /!\[OpenPost publishing result\]\(https:\/\/openpo\.st\/proof\.png\)/u);
  assert.doesNotMatch(markdown, /decoration\.svg/u);
});

test("documentation projection keeps one canonical heading for an ordinary source page", async () => {
  const directory = await fixtureDirectory();
  const sourcePath = path.join(directory, "accounts.md");
  await writeFile(
    sourcePath,
    "# Accounts\n\nConnect each destination account to the current workspace. [Open settings](https://app.openpo.st/settings).\n\n```md\n# Keep this shell comment.\n[Literal example](/kept-relative)\n```\n",
  );
  await generateAgentSurface({
    surface: "documentation",
    outputDirectory: directory,
    pages: [
      {
        sourcePath,
        outputPath: "accounts.md",
        canonical: "https://openpo.st/docs/usage/accounts",
        title: "Accounts",
        description: "Connect social accounts to OpenPost.",
      },
    ],
    discovery: {
      title: "OpenPost Documentation",
      description: "OpenPost product and operating documentation.",
      links: [],
    },
  });
  const markdown = await readFile(path.join(directory, "accounts.md"), "utf8");
  assert.equal((markdown.match(/^# Accounts$/gmu) ?? []).length, 1);
  assert.match(markdown, /^# Accounts$/mu);
  assert.match(markdown, /^# Keep this shell comment\.$/mu);
  assert.match(markdown, /\[Literal example\]\(\/kept-relative\)/u);
  assert.match(markdown, /Open settings/u);
  assert.doesNotMatch(markdown, /app\.openpo\.st/u);
});

test("documentation projection normalizes raw HTML constructs", async () => {
  const directory = await fixtureDirectory();
  const sourcePath = path.join(directory, "providers.md.source");
  await writeFile(
    sourcePath,
    `# Providers

<section><p>Keep the <strong>provider outcome</strong> visible.</p><ul><li>Ready</li><li>Blocked</li></ul></section>

OPENPOST_INLINE_CODE_0_ remains ordinary maintained prose.
`,
  );
  const projection = {
    surface: "documentation",
    outputDirectory: directory,
    pages: [
      {
        sourcePath,
        outputPath: "providers.md",
        canonical: "https://openpo.st/docs/providers/",
        title: "Providers",
        description: "Review provider requirements and outcomes.",
      },
    ],
    discovery: {
      title: "Documentation",
      description: "Provider documentation.",
      links: [],
    },
  };

  await generateAgentSurface(projection);
  const markdown = await readFile(path.join(directory, "providers.md"), "utf8");
  assert.match(markdown, /OPENPOST_INLINE_CODE_0_ remains ordinary maintained prose\./u);
  assert.match(markdown, /Keep the \*\*provider outcome\*\* visible\./u);
  assert.match(markdown, /- Ready\n- Blocked/u);
  assert.doesNotMatch(markdown, /:::|<section|<strong|<ul|<li/u);

  await writeFile(
    sourcePath,
    "# Providers\n\n<ProviderStatus>Approval is required.</ProviderStatus>\n",
  );
  await assert.rejects(
    generateAgentSurface(projection),
    /providers\.md\.source: unsupported meaning-bearing <providerstatus>/u,
  );

  await writeFile(sourcePath, "# Providers\n\n::: tabs\nProvider A\n:::\n");
  await assert.rejects(
    generateAgentSurface(projection),
    /providers\.md\.source: unsupported legacy documentation directive/u,
  );
});

test("documentation screenshots retain instructions and attribution in Markdown downloads", async () => {
  const directory = await fixtureDirectory();
  const sourcePath = path.join(directory, "integration.mdx");
  await writeFile(
    sourcePath,
    `# Connect a network

import { SetupScreenshot } from "@/components/setup-screenshot";

<SetupScreenshot
  src="/integrations/callback.png"
  darkSrc="/integrations/callback-dark.png"
  alt="Callback URL field"
  width={960}
  height={540}
  caption="Enter your OpenPost callback URL."
  sourceUrl="https://docs.postiz.com/providers/threads"
  edited
/>
`,
  );
  await generateAgentSurface({
    surface: "documentation",
    outputDirectory: directory,
    pages: [
      {
        sourcePath,
        outputPath: "integration.md",
        canonical: "https://openpo.st/docs/integration",
        title: "Connect a network",
        description: "Configure your provider app.",
      },
    ],
    discovery: { title: "Documentation", description: "Setup guides.", links: [] },
  });
  const markdown = await readFile(path.join(directory, "integration.md"), "utf8");
  assert.match(
    markdown,
    /!\[Callback URL field\]\(https:\/\/openpo\.st\/docs\/integrations\/callback\.png\)/u,
  );
  assert.match(markdown, /Enter your OpenPost callback URL\./u);
  assert.match(
    markdown,
    /\[Screenshot from Postiz's guide\]\(https:\/\/docs\.postiz\.com\/providers\/threads\)/u,
  );
  assert.match(markdown, /Example values edited with AI\. Portal layouts may change\./u);
  assert.doesNotMatch(markdown, /SetupScreenshot|import \{|callback-dark/u);
});

test("documentation components keep their meaning in Markdown downloads", async () => {
  const directory = await fixtureDirectory();
  const sourcePath = path.join(directory, "task.mdx");
  await writeFile(
    sourcePath,
    `# Schedule a post

<BeforeYouStart>
- A connected account
</BeforeYouStart>

<Steps>
<Step title="Write the post">
Press <Kbd>⌘ Enter</Kbd> to save.
</Step>
<Step title="Pick a time">

\`\`\`sh
openpost schedule
\`\`\`

</Step>
</Steps>

<Callout type="warning">
  Deleting a post cannot be undone. Check [Find and
  manage posts](/guides/posts) first.
</Callout>

<AgentPrompt title="Set it up with your agent">

\`\`\`text
Read https://openpo.st/docs/guides/scheduling.md, then schedule my draft.
\`\`\`

</AgentPrompt>

<Screenshot src="/docs/assets/screenshots/calendar-light.webp" darkSrc="/docs/assets/screenshots/calendar-dark.webp" alt="Calendar with a scheduled post" caption="Scheduled posts show in Calendar." />

<WhatsNext>
  <Card href="/guides/posts" title="Find and manage posts" description="Check delivery." />
</WhatsNext>
`,
  );
  await generateAgentSurface({
    surface: "documentation",
    outputDirectory: directory,
    pages: [
      {
        sourcePath,
        outputPath: "task.md",
        canonical: "https://openpo.st/docs/guides/scheduling",
        title: "Schedule a post",
        description: "Pick a time.",
      },
    ],
    discovery: { title: "Documentation", description: "Guides.", links: [] },
  });
  const markdown = await readFile(path.join(directory, "task.md"), "utf8");
  assert.match(markdown, /\*\*Before you start:\*\*\s+- A connected account/u);
  assert.match(markdown, /\*\*Step 1: Write the post\*\*\s+Press `⌘ Enter` to save\./u);
  assert.match(markdown, /\*\*Step 2: Pick a time\*\*\s+```sh\nopenpost schedule\n```/u);
  assert.match(markdown, /\*\*Warning:\*\*\s+Deleting a post cannot be undone\./u);
  assert.match(
    markdown,
    /\*\*Set it up with your agent:\*\*\s+```text\nRead https:\/\/openpo\.st\/docs\/guides\/scheduling\.md, then schedule my draft\.\n```/u,
  );
  assert.match(
    markdown,
    /\[Find and manage posts\]\(https:\/\/openpo\.st\/docs\/guides\/posts\) first\./u,
  );
  assert.match(
    markdown,
    /!\[Calendar with a scheduled post\]\(https:\/\/openpo\.st\/docs\/assets\/screenshots\/calendar-light\.webp\)\s+Scheduled posts show in Calendar\./u,
  );
  assert.match(
    markdown,
    /## What's next\s+- \[Find and manage posts\]\(https:\/\/openpo\.st\/docs\/guides\/posts\): Check delivery\./u,
  );
  assert.doesNotMatch(markdown, /<\/?[A-Z]/u);
});

test("documentation full corpus groups selected pages with provenance and no repeated wrappers", async () => {
  const directory = await fixtureDirectory();
  const includedSource = path.join(directory, "accounts.md.source");
  const excludedSource = path.join(directory, "notices.md.source");
  await writeFile(
    includedSource,
    "# Accounts\n\nConnect a destination. See [Review](https://openpo.st/docs/usage/accounts#review) or [watch a video](https://youtu.be/example).\n\n![Dashboard](https://openpo.st/docs/assets/screenshots/main-dark.png)\n\n## Review\n\nCheck access.\n\n| Role       | Access     |\n| ---------- | :--------: |\n| Owner      | Everything |\n\n```text\n| kept   |\n```\n",
  );
  await writeFile(excludedSource, "# Notices\n\nLegal notice body must stay separate.\n");
  const page = (overrides) => ({
    outputPath: path.basename(overrides.page),
    canonical: `https://openpo.st/docs/${overrides.page.replace(/\.md$/u, "")}`,
    title: overrides.title,
    description: `${overrides.title} documentation.`,
    ...overrides,
  });

  await generateAgentSurface({
    surface: "documentation",
    outputDirectory: directory,
    pages: [
      page({
        page: "usage/accounts.md",
        sourcePath: includedSource,
        title: "Accounts",
        catalog: {
          agentCorpus: { membership: "included", section: "user-guide" },
        },
      }),
      page({
        page: "development/notices.md",
        sourcePath: excludedSource,
        title: "Notices",
        catalog: {
          agentCorpus: {
            membership: "excluded",
            reason: "Legal text stays separate.",
          },
        },
      }),
    ],
    corpus: { title: "OpenPost Documentation Full Corpus" },
    discovery: {
      title: "Documentation",
      description: "OpenPost documentation.",
      links: [],
    },
  });

  const corpus = await readFile(path.join(directory, "llms-full.txt"), "utf8");
  assert.match(corpus, /^# OpenPost Documentation Full Corpus$/m);
  assert.match(corpus, /OpenPost convenience artifact/u);
  assert.match(corpus, /not part of the llms\.txt v2 proposal/u);
  assert.match(corpus, /^## User guide$/m);
  assert.match(corpus, /^### Accounts$/m);
  assert.match(
    corpus,
    /^Source: \[https:\/\/openpo\.st\/docs\/accounts\.md\]\(https:\/\/openpo\.st\/docs\/accounts\.md\)$/m,
  );
  assert.match(
    corpus,
    /See \[Review\]\(https:\/\/openpo\.st\/docs\/accounts\.md#review\) or watch a video\./u,
  );
  assert.match(
    corpus,
    /!\[Dashboard\]\(https:\/\/openpo\.st\/docs\/assets\/screenshots\/main-dark\.png\)/u,
  );
  assert.doesNotMatch(corpus, /youtu\.be/u);
  assert.match(corpus, /^#### Review$/m);
  assert.ok(corpus.includes("| Role | Access |\n| --- | :---: |\n| Owner | Everything |"));
  assert.ok(corpus.includes("| kept   |"));
  assert.doesNotMatch(
    corpus,
    /Notices|Legal notice body|Generated from|^Title:|^Description:|^Canonical:/m,
  );
});

test("documentation full corpus warns above 1 MiB and fails above 2 MiB", async () => {
  const directory = await fixtureDirectory();
  const pages = [];
  for (let index = 0; index < 10; index += 1) {
    const sourcePath = path.join(directory, `large-${index}.md.source`);
    await writeFile(sourcePath, `# Large ${index}\n\n${String(index).repeat(225 * 1024)}\n`);
    pages.push({
      sourcePath,
      outputPath: `large-${index}.md`,
      canonical: `https://openpo.st/docs/self-hosting/large-${index}`,
      title: `Large ${index}`,
      description: `Large documentation page ${index}.`,
      catalog: {
        agentCorpus: { membership: "included", section: "self-hosting" },
      },
    });
  }
  const warnings = [];
  const projection = {
    surface: "documentation",
    outputDirectory: directory,
    pages: pages.slice(0, 5),
    corpus: { title: "OpenPost Documentation Full Corpus" },
    warn: (message) => warnings.push(message),
    discovery: {
      title: "Documentation",
      description: "OpenPost documentation.",
      links: [],
    },
  };

  await generateAgentSurface(projection);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /exceeds 1 MiB/u);
  assert.ok(
    Buffer.byteLength(await readFile(path.join(directory, "llms-full.txt"))) < 2 * 1024 * 1024,
  );

  await assert.rejects(
    generateAgentSurface({ ...projection, pages }),
    /llms-full\.txt reaches or exceeds 2 MiB/u,
  );

  const exactDirectory = await fixtureDirectory();
  const exactSource = path.join(exactDirectory, "exact.md.source");
  await writeFile(exactSource, "# Exact boundary\n\nA\n");
  const exactProjection = {
    surface: "documentation",
    outputDirectory: exactDirectory,
    pages: [
      {
        sourcePath: exactSource,
        outputPath: "exact.md",
        canonical: "https://openpo.st/docs/self-hosting/exact-boundary",
        title: "Exact boundary",
        description: "Exact corpus boundary fixture.",
        catalog: {
          agentRepresentation: {
            membership: "ordinary",
            sizeException: { reviewed: true, reason: "Boundary fixture." },
          },
          agentCorpus: { membership: "included", section: "self-hosting" },
        },
      },
    ],
    corpus: { title: "OpenPost Documentation Full Corpus" },
    discovery: {
      title: "Documentation",
      description: "OpenPost documentation.",
      links: [],
    },
  };
  await generateAgentSurface(exactProjection);
  const oneByteCorpusSize = Buffer.byteLength(
    await readFile(path.join(exactDirectory, "llms-full.txt")),
  );
  const paddingBytes = 2 * 1024 * 1024 - oneByteCorpusSize;
  await writeFile(exactSource, `# Exact boundary\n\nA${"A".repeat(paddingBytes)}\n`);
  await assert.rejects(
    generateAgentSurface(exactProjection),
    /llms-full\.txt reaches or exceeds 2 MiB/u,
  );
});

test("projection validation rejects unsafe or incomplete production contracts", async () => {
  const directory = await fixtureDirectory();
  const htmlPath = path.join(directory, "index.html");
  await writeFile(htmlPath, marketingHTML);
  const base = {
    surface: "marketing",
    outputDirectory: directory,
    pages: [{ sourcePath: htmlPath, outputPath: "index.md" }],
    knownCanonicalURLs: ["https://openpo.st/", "https://openpo.st/features"],
    discovery: {
      title: "OpenPost",
      description: "Public product information.",
      links: [
        {
          title: "OpenPost overview",
          description: "Public product information.",
          url: "https://openpo.st/index.md",
        },
      ],
    },
  };

  await assert.rejects(
    generateAgentSurface({ ...base, pages: [...base.pages, ...base.pages] }),
    /duplicate output path: index\.md/,
  );
  const docsSource = path.join(directory, "duplicate-source.md");
  await writeFile(docsSource, "# Public guide\n\nOne maintained page.\n");
  await assert.rejects(
    generateAgentSurface({
      surface: "documentation",
      outputDirectory: directory,
      pages: ["first.md", "second.md"].map((outputPath) => ({
        sourcePath: docsSource,
        outputPath,
        canonical: "https://openpo.st/docs/guide",
        title: "Public guide",
        description: "One maintained page.",
      })),
      discovery: {
        title: "Documentation",
        description: "Public documentation.",
        links: [],
      },
    }),
    /duplicate canonical route: https:\/\/openpo\.st\/docs\/guide/u,
  );
  await assert.rejects(
    generateAgentSurface({
      ...base,
      discovery: {
        ...base.discovery,
        links: [
          {
            ...base.discovery.links[0],
            url: "https://openpo.st/missing.md",
          },
        ],
      },
    }),
    /discovery link has no generated artifact/,
  );
  await assert.rejects(
    generateAgentSurface({
      ...base,
      discovery: {
        ...base.discovery,
        links: [
          {
            ...base.discovery.links[0],
            url: "https://openpo.st/docs/does-not-exist.md",
          },
        ],
      },
    }),
    /discovery link has no generated artifact/,
  );
  await assert.rejects(
    generateAgentSurface({
      ...base,
      pages: [
        {
          sourcePath: path.join(directory, "absent.html"),
          outputPath: "index.md",
        },
      ],
    }),
    /missing canonical source/,
  );
  await assert.rejects(
    generateAgentSurface({
      ...base,
      discovery: {
        ...base.discovery,
        links: [
          {
            ...base.discovery.links[0],
            url: "https://app.openpo.st/publications.md",
          },
        ],
      },
    }),
    /private application route/,
  );
  await assert.rejects(
    generateAgentSurface({
      ...base,
      discovery: {
        ...base.discovery,
        links: [
          {
            ...base.discovery.links[0],
            url: "https://app.openpo.st/workspaces",
          },
        ],
      },
    }),
    /private application route/,
  );

  await writeFile(
    docsSource,
    "# Public guide\n\nUseful public instructions. data-sveltekit-fetched={workspace: privateState}\n",
  );
  await assert.rejects(
    generateAgentSurface({
      surface: "documentation",
      outputDirectory: directory,
      pages: [
        {
          sourcePath: docsSource,
          outputPath: "guide.md",
          canonical: "https://openpo.st/docs/guide",
          title: "Public guide",
          description: "Useful public instructions.",
        },
      ],
      discovery: {
        title: "Documentation",
        description: "Public documentation.",
        links: [],
      },
    }),
    /https:\/\/openpo\.st\/docs\/guide: generated representation contains serialized application state/u,
  );

  await writeFile(
    htmlPath,
    marketingHTML.replace(
      '<a href="/features">See the features</a>',
      '<a href="/missing">Missing page</a>',
    ),
  );
  await assert.rejects(
    generateAgentSurface(base),
    /https:\/\/openpo\.st\/: broken internal link.*\/missing/u,
  );

  await writeFile(
    htmlPath,
    marketingHTML.replace(
      '<a href="/features">See the features</a>',
      '<a href="https://openpo.st/docs/does-not-exist">Missing docs page</a>',
    ),
  );
  await assert.rejects(
    generateAgentSurface({
      ...base,
      knownCanonicalURLs: [...base.knownCanonicalURLs, "https://openpo.st/docs/usage/"],
    }),
    /https:\/\/openpo\.st\/: broken internal link.*openpo\.st\/docs\/does-not-exist/u,
  );

  await writeFile(
    htmlPath,
    marketingHTML.replace(
      '<a href="/features">See the features</a>',
      '<a href="#missing-section">Missing section</a>',
    ),
  );
  await assert.rejects(
    generateAgentSurface(base),
    /https:\/\/openpo\.st\/: broken internal fragment #missing-section/u,
  );

  const featuresPath = path.join(directory, "features.html");
  await writeFile(featuresPath, '<main><h1 id="present">Features</h1></main>');
  await writeFile(
    htmlPath,
    marketingHTML.replace(
      '<a href="/features">See the features</a>',
      '<a href="/features#missing-section">Missing feature section</a>',
    ),
  );
  await assert.rejects(
    generateAgentSurface({
      ...base,
      fragmentSources: [
        {
          canonical: "https://openpo.st/features",
          sourcePath: featuresPath,
        },
      ],
    }),
    /https:\/\/openpo\.st\/: broken internal fragment #missing-section/u,
  );

  await writeFile(
    htmlPath,
    marketingHTML.replace(
      '<a href="/features">See the features</a>',
      "<canvas>Important chart</canvas>",
    ),
  );
  await assert.rejects(
    generateAgentSurface(base),
    /https:\/\/openpo\.st\/: unsupported meaning-bearing <canvas>/u,
  );
});

const agentDiscoveryLinks = `<link rel="alternate" type="text/markdown" href="https://openpo.st/docs/guide.md">
  <link rel="alternate" type="text/plain" href="https://openpo.st/docs/llms.txt">`;

async function inspectDocumentationHTML(html, linkedFragments = []) {
  const directory = await fixtureDirectory();
  const sourcePath = path.join(directory, "guide.mdx");
  const discoveryHTMLPath = path.join(directory, "guide.html");
  await writeFile(discoveryHTMLPath, html);
  await writeFile(
    sourcePath,
    `# Guide\n\n${linkedFragments.map((id) => `[${id}](#${id})`).join(" ")}\n`,
  );
  await generateAgentSurface({
    surface: "documentation",
    outputDirectory: directory,
    pages: [
      {
        sourcePath,
        discoveryHTMLPath,
        outputPath: "guide.md",
        canonical: "https://openpo.st/docs/guide",
        title: "Guide",
        description: "Inspect HTML5 fragment and head rules.",
      },
    ],
    knownCanonicalURLs: ["https://openpo.st/docs/guide"],
    fragmentSources: [{ canonical: "https://openpo.st/docs/guide", sourcePath: discoveryHTMLPath }],
    discovery: {
      title: "Documentation",
      description: "Public documentation.",
      links: [
        {
          title: "Guide",
          description: "Inspect HTML5 fragment and head rules.",
          url: "https://openpo.st/docs/guide.md",
        },
      ],
    },
  });
}

test("HTML fragment extraction follows HTML5 template rules in HTML, SVG, and MathML", async () => {
  // Contents of an HTML `<template>` are not linkable, but its own ID is. Inside SVG and
  // MathML a `<template>` is an ordinary element, except below an HTML integration point.
  for (const { body, linkable, hidden } of [
    {
      body: `<template id="tpl"><div id="inside"></div></template>
        <template id="outer"><template id="inner"><div id="deep"></div></template></template>
        <p id="after"></p>`,
      linkable: ["tpl", "outer", "after"],
      hidden: ["inside", "inner", "deep"],
    },
    {
      body: `<svg><template /><g id="after"></g></svg>
        <svg><template id="tpl"><g id="inside"></g></template></svg>`,
      linkable: ["after", "tpl", "inside"],
      hidden: [],
    },
    ...["foreignObject", "desc", "title"].map((name) => ({
      body: `<svg><${name}><template id="tpl"><div id="hidden"></div></template></${name}><g id="after"></g></svg>`,
      linkable: ["tpl", "after"],
      hidden: ["hidden"],
    })),
    ...["mi", "mo", "mn", "ms", "mtext", 'annotation-xml encoding="text/html"'].map((name) => ({
      body: `<math><${name}><template id="tpl"><div id="hidden"></div></template></${name.split(" ")[0]}><mrow id="after"></mrow></math>`,
      linkable: ["tpl", "after"],
      hidden: ["hidden"],
    })),
    {
      body: '<math><annotation-xml><template id="tpl"><mrow id="inside"></mrow></template></annotation-xml></math>',
      linkable: ["tpl", "inside"],
      hidden: [],
    },
  ]) {
    const html = `<!doctype html><html><head>${agentDiscoveryLinks}</head><body>${body}</body></html>`;
    await inspectDocumentationHTML(html, linkable);
    for (const id of hidden) {
      await assert.rejects(
        inspectDocumentationHTML(html, [id]),
        new RegExp(`broken internal fragment #${id}`, "u"),
        body,
      );
    }
  }
});

test("head discovery extraction reads only links that HTML5 keeps inside the head", async () => {
  await inspectDocumentationHTML(`<!doctype html>
<html>
<!-- <head></head> -->
<head>
  <title>Using </head> tags</title>
  <meta name="description" content="Literal </head> inside meta">
  <style>head::before { content: "</head>"; }</style>
  <script>const tag = "</head>";</script>
  <noscript><div></div></noscript>
  <template><div></div></template>
  ${agentDiscoveryLinks}
</head>
<body></body>
</html>`);

  // Content the head cannot hold closes it, so the links after it belong to the body.
  for (const content of ["<div></div>", "<svg></svg>", "Loose text"]) {
    await assert.rejects(
      inspectDocumentationHTML(
        `<!doctype html><html><head><title>Guide</title>${content}${agentDiscoveryLinks}</head><body></body></html>`,
      ),
      /canonical HTML is missing Agent-readable discovery links/u,
      content,
    );
  }
});

test(
  "both production builds emit canonical homepage artifacts and discovery",
  { timeout: productionBuildTestTimeoutMs },
  async () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const turboPlan = await readTurboPublicBuildPlan(root);
    const plannedTasks = new Map(turboPlan.tasks.map((task) => [task.taskId, task]));
    const publicBuilds = [
      ["marketing", "@openpost/site#build", "dist/**"],
      ["documentation", "@openpost/docs#build", "out/**"],
    ];
    for (const [surface, taskID, output] of publicBuilds) {
      const task = plannedTasks.get(taskID);
      assert.ok(
        Object.keys(task.inputs).includes("../../scripts/generate-agent-surfaces.mjs"),
        `${surface} cache key must include the shared generator`,
      );
      assert.ok(
        task.outputs.includes(output),
        `${surface} cache must restore the complete public artifact`,
      );
      assert.ok(
        task.dependencies.includes("@openpost/social-images#check"),
        `${surface} build must follow the shared route catalogue check`,
      );
    }

    if (prebuiltProductionArtifacts) {
      await requirePrebuiltProductionArtifacts(root);
    } else {
      await ensureProductionBuilds(root, turboPlan);
    }

    for (const [surface, headersPath, canonicalPaths, plainTextPaths] of [
      [
        "marketing",
        path.join(root, "apps/marketing/dist/_headers"),
        marketingRouteManifest
          .filter((route) => ["static", "platform", "tool"].includes(route.agentRepresentation))
          .map((route) => new URL(route.canonical).pathname),
        ["/llms.txt"],
      ],
      [
        "documentation",
        path.join(root, "apps/docs/out/_headers"),
        docsSocialEntries.map((entry) => new URL(entry.canonical).pathname),
        ["/llms.txt", "/llms-full.txt"],
      ],
    ]) {
      const headers = await readFile(headersPath, "utf8");
      assert.ok(
        headerRuleHas(headers, "/index.md", "Content-Type: text/markdown; charset=utf-8"),
        `${surface} Markdown artifacts must keep their media type`,
      );
      assert.ok(
        headerRuleHas(headers, "/index.md", "Vary: Accept"),
        `${surface} Markdown artifacts must vary at the origin`,
      );
      for (const pathname of plainTextPaths) {
        assert.ok(
          headerRuleHas(headers, pathname, "Content-Type: text/plain; charset=utf-8"),
          `${surface} must keep ${pathname} plain text`,
        );
      }
      for (const pathname of canonicalPaths) {
        assert.ok(
          headerRuleHas(headers, pathname, "Vary: Accept"),
          `${surface} must vary canonical ${pathname} at the origin`,
        );
      }
      assert.ok(
        headers.split("\n").filter((line) => line && !/^\s/u.test(line) && !line.startsWith("#"))
          .length <= 100,
        `${surface} must stay within the Pages _headers Free limit`,
      );
      assert.ok(
        headers.split("\n").every((line) => line.length <= 2000),
        `${surface} must stay within the Pages _headers line limit`,
      );
      assert.doesNotMatch(headers, /\n\/assets(?:\/|\*)|\n\/unknown/u);
    }

    for (const production of [
      {
        directory: path.join(root, "apps/marketing/dist"),
        canonical: "https://openpo.st/",
        discoveryTarget: "https://openpo.st/index.md",
      },
      {
        directory: path.join(root, "apps/docs/out"),
        canonical: "https://openpo.st/docs",
        discoveryTarget: "https://openpo.st/docs/index.md",
      },
    ]) {
      const markdown = await readFile(path.join(production.directory, "index.md"), "utf8");
      const discovery = await readFile(path.join(production.directory, "llms.txt"), "utf8");
      assert.match(markdown, /^<!-- Generated from the canonical OpenPost public page/m);
      assert.match(
        markdown,
        new RegExp(`^Canonical: ${production.canonical.replaceAll(".", "\\.")}$`, "m"),
      );
      assert.equal((markdown.match(/^# /gm) ?? []).length, 1);
      assert.ok(
        markdown.length > 500,
        `${production.canonical} Markdown must preserve useful meaning`,
      );
      assert.match(discovery, new RegExp(production.discoveryTarget.replaceAll(".", "\\.")));
    }

    const marketingDirectory = path.join(root, "apps/marketing/dist");
    const expectedMarketingMarkdown = marketingRouteManifest.map((route) =>
      route.path === "/" ? "index.md" : `${route.path.slice(1)}.md`,
    );
    const expectedMarketingHTML = marketingRouteManifest.map((route) =>
      route.path === "/" ? "index.html" : `${route.path.slice(1)}.html`,
    );
    assert.deepEqual(
      await filesWithSuffix(marketingDirectory, ".md"),
      [
        "auth.md",
        "sitemap.md",
        "image-editor-models/LICENSE.md",
        "image-editor-models/README.md",
        ...expectedMarketingMarkdown,
      ].toSorted(),
      "every manifest-owned marketing route and the auth discovery file must have one Markdown artifact and no stale alias",
    );
    assert.deepEqual(
      await filesWithSuffix(marketingDirectory, ".html"),
      ["404.html", ...expectedMarketingHTML].toSorted(),
      "every manifest-owned marketing route must have one HTML artifact and no stale alias",
    );
    const firstMarketingSurface = await artifactSnapshot(marketingDirectory, [
      "_headers",
      ".well-known/api-catalog",
      ".well-known/ard.json",
      ".well-known/agent-skills/index.json",
      ".well-known/agent-skills/openpost-cli.tar.gz",
      ".well-known/integrations.json",
      ".well-known/mcp/server-card.json",
      "openapi.json",
      "auth.md",
      "llms.txt",
      "llms-full.txt",
      "sitemap.md",
      "sitemap.xml",
      ...expectedMarketingMarkdown,
    ]);
    const firstMarketingHTML = new Map(
      await mapWithConcurrency(marketingRouteManifest, 16, async (route) => {
        const outputPath = route.path === "/" ? "index.md" : `${route.path.slice(1)}.md`;
        const htmlPath = route.path === "/" ? "index.html" : `${route.path.slice(1)}.html`;
        const [html, markdown] = await Promise.all([
          readFile(path.join(marketingDirectory, htmlPath), "utf8"),
          readFile(path.join(marketingDirectory, outputPath), "utf8"),
        ]);
        const document = parseForHTMLContract(html);
        const semantic = deterministicSemanticHTML(document);
        const { headNodes } = productionHTMLContract(document, {
          canonical: route.canonical,
          description: route.description,
          title: route.title,
        });
        const guide = {
          "/platforms/googlebusiness": ["google-business", /location/i],
          "/platforms/pinterest": ["pinterest", /board/i],
          "/platforms/snapchat": ["snapchat", /self-hosted/i],
        }[route.path];
        if (guide) {
          const [slug, requirement] = guide;
          assert.match(markdown, requirement);
          assert.ok(markdown.includes(`https://openpo.st/docs/self-hosting/integrations/${slug}`));
        }
        assert.ok(
          headNodes.some(
            (node) =>
              node.tagName === "link" &&
              documentAttribute(node, "rel") === "alternate" &&
              documentAttribute(node, "type") === "text/markdown" &&
              documentAttribute(node, "href") === new URL(outputPath, "https://openpo.st/").href,
          ),
          `${route.canonical} must advertise its explicit Markdown artifact`,
        );
        assert.ok(
          markdown.split("\n").includes(`Title: ${route.title}`),
          `${route.canonical} must keep its canonical title in Markdown metadata`,
        );
        assert.ok(markdown.includes(`\nDescription: ${route.description}\n`));
        assert.match(
          markdown,
          new RegExp(`^Canonical: ${route.canonical.replaceAll(".", "\\.")}/?$`, "m"),
        );
        assert.equal((markdown.match(/^# /gm) ?? []).length, 1);
        assert.ok(Buffer.byteLength(markdown, "utf8") <= 256 * 1024);
        assert.ok(markdownPlainText(markdown).length >= 300);
        assert.doesNotMatch(
          markdownOutsideFences(markdown),
          /<script|data-sveltekit|__sveltekit|<!--@include:|^:::[ \t]/imu,
        );
        assert.doesNotMatch(markdown, /Navigation noise|https:\/\/app\.openpo\.st/u);
        assert.doesNotMatch(markdownOutsideFences(markdown), /\]\((?:\/|\.\.\/|\.\/)/u);
        return [htmlPath, semantic];
      }),
    );

    const staticRoutes = marketingRouteManifest.filter(
      (entry) => entry.agentRepresentation === "static",
    );

    const marketingDiscovery = await readFile(path.join(marketingDirectory, "llms.txt"), "utf8");
    assert.match(marketingDiscovery, /^## When to use OpenPost$/m);
    assert.match(marketingDiscovery, /^## When OpenPost is not a fit$/m);
    for (const url of [
      "https://openpo.st/docs/openapi.json",
      "https://openpo.st/docs/automate/index.md",
      "https://openpo.st/docs/automate/cli/index.md",
      "https://openpo.st/docs/mcp/index.md",
    ])
      assert.ok(marketingDiscovery.includes(url));
    assert.doesNotMatch(marketingDiscovery, /https:\/\/openpo\.st\/docs\/automate\/cli\.md/u);
    for (const route of staticRoutes.filter(
      (entry) => entry.agentDiscovery.membership === "primary",
    )) {
      const output = route.path === "/" ? "index.md" : `${route.path.slice(1)}.md`;
      assert.match(marketingDiscovery, new RegExp(`https://openpo\\.st/${output}`));
    }
    assert.match(marketingDiscovery, /^## Optional$/m);
    assert.doesNotMatch(marketingDiscovery, /privacy\.md|terms\.md|refunds\.md|changelog\.md/u);

    const sitemap = await readFile(path.join(marketingDirectory, "sitemap.xml"), "utf8");
    assert.doesNotMatch(sitemap, /\.md(?:<|$)/u);
    const sitemapURLs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1]);
    assert.deepEqual(
      sitemapURLs.toSorted(),
      marketingRouteManifest.map((route) => new URL(route.canonical).href).toSorted(),
    );
    assert.equal(new Set(sitemapURLs).size, sitemapURLs.length);

    const pricing = await readFile(path.join(marketingDirectory, "pricing.md"), "utf8");
    const planCatalog = JSON.parse(
      await readFile(path.join(root, "packages/plan-catalog/src/catalog.json"), "utf8"),
    );
    const formatted = planCatalog.plans.map((plan) => ({
      ...plan,
      monthly: `$${plan.monthly_price_usd}/month`,
      annual: `$${plan.annual_price_usd}/year`,
      storage: `${plan.limits.media_bytes_stored / 1_000_000_000} GB`,
    }));
    assert.match(
      pricing,
      new RegExp(
        formatted
          .map(
            (plan) =>
              `${plan.name.replaceAll("$", "\\$")}[\\s\\S]*\\$${plan.monthly_price_usd.toLocaleString("en-US")} /month`,
          )
          .join("[\\s\\S]*"),
        "u",
      ),
    );
    const exactRows = [
      ["Workspaces", ...formatted.map((plan) => plan.limits.workspaces.toLocaleString("en-US"))],
      [
        "Social accounts",
        ...formatted.map((plan) => plan.limits.social_accounts.toLocaleString("en-US")),
      ],
      [
        "Scheduled posts / month",
        ...formatted.map((plan) => plan.limits.scheduled_posts_monthly.toLocaleString("en-US")),
      ],
      ["Media storage", ...formatted.map((plan) => plan.storage)],
      [
        "People, including you",
        ...formatted.map((plan) => plan.limits.team_members.toLocaleString("en-US")),
      ],
    ];
    for (const row of exactRows)
      assert.match(pricing, new RegExp(`^\\| ${row.join(" \\| ")} \\|$`, "mu"));
    assert.match(pricing, new RegExp(`${planCatalog.purchase_terms.trial_days}-day`, "u"));
    assert.match(
      pricing,
      planCatalog.purchase_terms.card_required
        ? /A card is required at checkout\./u
        : /No card is required at checkout\./u,
    );
    for (const policy of ["privacy", "terms", "refunds"]) {
      const html = await readFile(path.join(marketingDirectory, `${policy}.html`), "utf8");
      const markdown = await readFile(path.join(marketingDirectory, `${policy}.md`), "utf8");
      const plainText = markdownPlainText(markdown);
      let previousEnd = 0;
      for (const exactText of legalTextChunks(html)) {
        const position = plainText.indexOf(exactText, previousEnd);
        assert.notEqual(position, -1, `${policy}.md omitted, changed, or reordered: ${exactText}`);
        previousEnd = position + exactText.length;
      }
    }

    const docsDirectory = path.join(root, "apps/docs/out");
    const docsDiscovery = await readFile(path.join(docsDirectory, "llms.txt"), "utf8");
    assert.match(docsDiscovery, /private workspace data, tokens, connected accounts/u);
    const docsCorpus = await readFile(path.join(docsDirectory, "llms-full.txt"), "utf8");
    const ordinaryDocs = docsSocialEntries.filter(
      (entry) => entry.agentRepresentation.membership === "ordinary",
    );
    const expectedDocsMarkdown = ordinaryDocs.map((entry) => entry.page.replace(/\.mdx$/, ".md"));
    const expectedDocsHTML = ordinaryDocs.map((entry) =>
      entry.route === "/" ? "index.html" : `${entry.route.slice(1)}.html`,
    );
    assert.deepEqual(
      await filesWithSuffix(docsDirectory, ".md"),
      ["sitemap.md", ...expectedDocsMarkdown].toSorted(),
      "every catalogue-owned documentation route must have one Markdown artifact and no stale alias",
    );
    const docsHTML = await filesWithSuffix(docsDirectory, ".html");
    const indexableFlags = await mapWithConcurrency(docsHTML, 32, async (file) => {
      const html = await readFile(path.join(docsDirectory, file), "utf8");
      return !hasNoindexRobotsMeta(html);
    });
    const indexableDocsHTML = docsHTML.filter((_, index) => indexableFlags[index]);
    const docsHomePath = path.join(docsDirectory, "index.html");
    const docsHomeHTML = await readFile(docsHomePath, "utf8");
    // The pinned Bun test runner can lose piped child diagnostics.
    const metadataDirectory = await fixtureDirectory();
    const metadataDiagnosticPath = path.join(metadataDirectory, "stderr.txt");
    try {
      for (const robots of [
        '<meta name="robots" content="noindex" />',
        '<meta name="robots" content="NOINDEX" />',
        '<meta content="noindex" name="robots" />',
      ]) {
        try {
          await writeFile(docsHomePath, docsHomeHTML.replace("</head>", `${robots}</head>`));
          const check = Bun.spawn(["bun", "apps/docs/scripts/check-social-metadata-output.mjs"], {
            cwd: root,
            stdout: "ignore",
            stderr: Bun.file(metadataDiagnosticPath),
          });
          const exitCode = await check.exited;
          const stderr = await readFile(metadataDiagnosticPath, "utf8");
          assert.equal(exitCode, 1, "a catalogue page must reject noindex");
          assert.match(
            stderr,
            /index\.html: a catalogue page must remain indexable/u,
            "a downloadable kit must not make the metadata gate ignore noindex on a real page",
          );
        } finally {
          await writeFile(docsHomePath, docsHomeHTML);
        }
      }
    } finally {
      await rm(metadataDirectory, { recursive: true, force: true });
    }
    for (const file of expectedDocsHTML) assert.ok(docsHTML.includes(file), `Missing ${file}`);
    const schema = JSON.parse(await readFile(path.join(docsDirectory, "openapi.json"), "utf8"));
    const operations = Object.values(schema.paths).flatMap((item) =>
      Object.entries(item)
        .filter(([method]) =>
          ["get", "post", "put", "patch", "delete", "head", "options", "trace"].includes(method),
        )
        .map(([, operation]) => operation.operationId),
    );
    const endpointPages = docsHTML.filter((file) => file.startsWith("api-reference/"));
    assert.deepEqual(
      [...new Set(endpointPages.map((file) => path.basename(file, ".html")))].sort(),
      operations.sort(),
      "every OpenAPI operation must have a rendered reference page",
    );
    const firstDocsSurface = await artifactSnapshot(docsDirectory, [
      "_headers",
      "llms-full.txt",
      "llms.txt",
      "sitemap.md",
      "sitemap.xml",
      ...expectedDocsMarkdown,
    ]);
    const firstDocsHTML = new Map(
      await mapWithConcurrency(ordinaryDocs, 16, async (entry) => {
        const htmlPath = entry.route === "/" ? "index.html" : `${entry.route.slice(1)}.html`;
        const [html, markdown] = await Promise.all([
          readFile(path.join(docsDirectory, htmlPath), "utf8"),
          readFile(path.join(docsDirectory, entry.page.replace(/\.mdx$/, ".md")), "utf8"),
        ]);
        const document = parseForHTMLContract(html);
        const semantic = deterministicSemanticHTML(document);
        productionHTMLContract(document, {
          canonical: entry.canonical,
          description: entry.description,
          title: `${entry.socialTitle} | OpenPost Docs`,
          home: entry.page === "index.mdx",
        });
        assert.ok(
          html.includes(
            `rel="alternate" type="text/markdown" href="${new URL(entry.page.replace(/\.mdx$/, ".md"), "https://openpo.st/docs/").href}"`,
          ),
        );
        assert.match(
          html,
          /rel="alternate" type="text\/plain" href="https:\/\/openpo\.st\/docs\/llms-full\.txt"/u,
        );
        assert.match(
          html,
          /rel="alternate" type="text\/plain" href="https:\/\/openpo\.st\/docs\/llms\.txt"/u,
        );
        assert.ok(markdown.includes(`\nTitle: ${entry.socialTitle}\n`));
        assert.ok(markdown.includes(`\nDescription: ${entry.description}\n`));
        assert.ok(markdown.includes(`\nCanonical: ${entry.canonical}\n`));
        assert.ok(markdown.includes(`\n# ${entry.socialTitle}\n`));
        assert.equal((markdownOutsideFences(markdown).match(/^# /gmu) ?? []).length, 1);
        assert.ok(markdownPlainText(markdown).length >= 300);
        if (!entry.agentRepresentation.sizeException) {
          assert.ok(Buffer.byteLength(markdown, "utf8") <= 256 * 1024);
        }
        assert.doesNotMatch(markdownOutsideFences(markdown), /\]\((?:\/|\.\.\/|\.\/)/u);
        assert.doesNotMatch(
          markdownOutsideFences(markdown),
          /<script|data-sveltekit|__sveltekit|<!--@include:|^:::[ \t]/imu,
        );
        return [htmlPath, semantic];
      }),
    );

    for (const [key, title] of [
      ["user-guide", "User guide"],
      ["video-editor", "Video Editor"],
      ["image-editor", "Image Editor"],
      ["workflows", "Automations"],
      ["automate", "Developers"],
      ["mcp", "AI assistants"],
      ["self-hosting", "Self-hosting"],
      ["api", "API"],
    ]) {
      assert.match(docsDiscovery, new RegExp(`^## ${title}$`, "m"));
      const entry = docsSocialEntries.find((candidate) => candidate.agentDiscovery.section === key);
      assert.ok(entry);
      assert.ok(
        docsDiscovery.includes(
          new URL(entry.page.replace(/\.mdx$/, ".md"), "https://openpo.st/docs/").href,
        ),
      );
    }
    assert.match(docsDiscovery, /\[OpenAPI JSON\]\(https:\/\/openpo\.st\/docs\/openapi\.json\)/u);
    assert.match(
      docsDiscovery,
      /\[OpenPost documentation full corpus\]\(https:\/\/openpo\.st\/docs\/llms-full\.txt\)/u,
    );
    assert.ok(Buffer.byteLength(docsCorpus, "utf8") < 1024 * 1024);
    assert.match(docsCorpus, /OpenPost convenience artifact/u);
    assert.match(docsCorpus, /not part of the llms\.txt v2 proposal/u);
    assert.doesNotMatch(
      docsCorpus,
      /Generated from the canonical|^Title:[^\n]*\nDescription:[^\n]*\nCanonical:/m,
    );
    assert.doesNotMatch(docsCorpus, /"openapi"\s*:\s*"3\./u);
    assert.doesNotMatch(
      docsCorpus,
      /^### (?:Privacy Policy|Terms of Service|Refund Policy|Changelog)$/m,
    );
    for (const entry of docsSocialEntries) {
      const artifact = new URL(entry.page.replace(/\.mdx$/, ".md"), "https://openpo.st/docs/").href;
      const provenance = `Source: [${artifact}](${artifact})`;
      if (entry.agentCorpus.membership === "included") {
        assert.ok(docsCorpus.includes(provenance), `${entry.page} is missing from llms-full.txt`);
      } else {
        assert.equal(
          docsCorpus.includes(provenance),
          false,
          `${entry.page} must stay out of llms-full.txt: ${entry.agentCorpus.reason}`,
        );
      }
    }
    for (const entry of docsSocialEntries.filter(
      (candidate) => candidate.agentDiscovery.membership === "unlisted",
    )) {
      assert.equal(
        docsDiscovery.includes(
          `(${new URL(entry.page.replace(/\.mdx$/, ".md"), "https://openpo.st/docs/").href})`,
        ),
        false,
      );
    }
    const docsSitemap = await readFile(path.join(docsDirectory, "sitemap.xml"), "utf8");
    assert.doesNotMatch(docsSitemap, /\.md(?:<|$)/u);
    assert.deepEqual(
      [...docsSitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1]).toSorted(),
      indexableDocsHTML
        .filter((file) => !["404.html", "_not-found.html", "_not-found/index.html"].includes(file))
        .map((file) =>
          file === "index.html"
            ? "https://openpo.st/docs"
            : new URL(file.replace(/\.html$/, ""), "https://openpo.st/docs/").href,
        )
        .toSorted(),
    );

    // Recording-only pushes change content, not either compiler or generator.
    // Keep every output assertion above; core CI and manual qualification also
    // retain the independent cold/rebuild determinism proof below.
    if (prebuiltProductionArtifacts && process.env.OPENPOST_PUBLIC_ARTIFACTS_REBUILD_PROOF === "0")
      return;

    // Marketing must build independently of generated application configuration.
    // Shared package prerequisites (@openpost/dither, @openpost/ui,
    // @openpost/social-images) are built once before forcing both surface
    // builds in parallel so they never race on shared package outputs.
    const appConfig = path.join(root, "apps/web/.svelte-kit/tsconfig.json");
    const previousConfig = await readFile(appConfig).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    await rm(appConfig, { force: true });
    try {
      await runPublicBuilds(root, { force: true, turboPlan });
    } finally {
      if (previousConfig) await writeFile(appConfig, previousConfig);
    }
    const [rebuiltDocsHTML, rebuiltMarketingHTML] = await Promise.all([
      semanticHTMLSnapshot(docsDirectory, expectedDocsHTML),
      semanticHTMLSnapshot(marketingDirectory, expectedMarketingHTML),
      assertArtifactSnapshot(docsDirectory, firstDocsSurface),
      assertArtifactSnapshot(marketingDirectory, firstMarketingSurface),
    ]);
    assert.deepEqual(rebuiltDocsHTML, firstDocsHTML);
    assert.deepEqual(rebuiltMarketingHTML, firstMarketingHTML);
  },
);
