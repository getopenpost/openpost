import { createHash } from "node:crypto";
import { access, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const MISSING_FILE = Symbol("missing-file");
export const docsOutputs = [
  "apps/web/openapi.json",
  "apps/docs/.generated/openapi.json",
  "apps/docs/public/openapi.json",
  "apps/docs/content/docs/guides/media-limits.mdx",
  "apps/docs/content/docs/self-hosting/settings-reference.mdx",
  "apps/docs/content/docs/mcp/mcp-guide/tool-reference.mdx",
  "apps/docs/content/docs/automate/cli/reference.mdx",
];

export const docsGeneratorModules = [
  {
    directory: "apps/server",
    targets: [
      "./cmd/openpost-openapi",
      "./cmd/openpost-media-limits",
      "./cmd/openpost-settings-reference",
      "./cmd/openpost-mcp-tools",
    ],
  },
  {
    directory: "apps/cli",
    targets: ["./cmd/openpost-docs"],
  },
];

// Explicit non-package files that directly affect the 7 generated outputs:
// Go module lockfiles, the direct os.ReadFile target of openpost-media-limits,
// the generator scripts themselves, and the oxfmt configs used to format outputs.
export const docsStaticInputFiles = [
  ".oxfmtrc.json",
  "apps/cli/go.mod",
  "apps/cli/go.sum",
  "apps/server/go.mod",
  "apps/server/go.sum",
  "apps/server/internal/api/handlers/media.go",
  "apps/web/.oxfmtrc.json",
  "scripts/docs-input-cache.mjs",
  "scripts/sync-docs-openapi.mjs",
];

// Build-affecting fields from `go env -json`. Machine/checkout/cache paths
// (GOMOD, GOCACHE, GOMODCACHE, GOPATH, GOBIN, GOENV, GOROOT, GOTOOLDIR,
// GOTMPDIR, GOTELEMETRYDIR) and network/proxy settings (GOPROXY, GOSUMDB, etc.)
// do not affect the generated documentation outputs.
const relevantGoEnvKeys = [
  "AR",
  "CC",
  "CGO_CFLAGS",
  "CGO_CPPFLAGS",
  "CGO_CXXFLAGS",
  "CGO_ENABLED",
  "CGO_FFLAGS",
  "CGO_LDFLAGS",
  "CXX",
  "GCCGO",
  "GO111MODULE",
  "GO386",
  "GOAMD64",
  "GOARCH",
  "GOARM",
  "GOARM64",
  "GODEBUG",
  "GOEXE",
  "GOEXPERIMENT",
  "GOFIPS140",
  "GOFLAGS",
  "GOGCCFLAGS",
  "GOHOSTARCH",
  "GOHOSTOS",
  "GOMIPS",
  "GOMIPS64",
  "GOOS",
  "GOPPC64",
  "GORISCV64",
  "GOTOOLCHAIN",
  "GOVERSION",
  "GOWASM",
  "GOWORK",
  "PKG_CONFIG",
];

// Environment variables outside `go env -json` that can still affect C/CGO
// compilation or deterministic output formatting/locale.
const relevantExtraEnvPattern =
  /^(?:CGO_(?:CFLAGS|CPPFLAGS|CXXFLAGS|FFLAGS|LDFLAGS)_(?:ALLOW|DISALLOW)|CFLAGS|CPPFLAGS|CXXFLAGS|LDFLAGS|SOURCE_DATE_EPOCH|TZ|LANG|LC_.*)$/u;

// None of the five Go docs generators or `bun fmt --no-script` read CI,
// deployment, Vite, or OPENPOST_* variables (openpost-settings-reference
// explicitly clears OPENPOST_* so defaults match a fresh self-hosted instance).
// Stripping them from both execution and keys guarantees they cannot affect
// outputs or bust caches across jobs, branches, or commits.
export function docsGeneratorEnvironment(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) => value !== undefined && !/^(?:GITHUB_|CF_|VITE_|OPENPOST_)/u.test(name),
    ),
  );
}

export function filterGoEnvForDocsKey(goEnv, env = {}) {
  const sanitized = docsGeneratorEnvironment(env);
  const filtered = {};
  for (const key of relevantGoEnvKeys) {
    let value = goEnv[key];
    const override = sanitized[key];
    if (override !== undefined && override !== "") {
      value = override;
    }
    if (value === undefined) continue;
    if (key === "GOWORK" && value === "off") value = "";
    if (key === "GOGCCFLAGS" && typeof value === "string") {
      // Go chooses a fresh compiler scratch directory for every env probe.
      // Its prefix-map target is stable and this path never reaches outputs.
      value = value.replace(/-ffile-prefix-map=\S*go-build\d+=/gu, "-ffile-prefix-map=<go-build>=");
    }
    filtered[key] = value;
  }
  return filtered;
}

export function relevantDocsEnvEntries(env = process.env) {
  const sanitized = docsGeneratorEnvironment(env);
  return Object.entries(sanitized)
    .filter(([name, value]) => value !== undefined && relevantExtraEnvPattern.test(name))
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

async function commandAsync(root, program, args, env = docsGeneratorEnvironment()) {
  const child = Bun.spawn([program, ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "ignore",
    env,
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }, 120_000);
  try {
    const [status, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    if (timedOut || status !== 0) throw new Error(`Cannot establish docs inputs: ${program}`);
    return stdout;
  } finally {
    clearTimeout(timer);
  }
}

export function hashSourceFiles(hash, root, files, cache) {
  const inputs = files.filter(
    (file) => !file.endsWith("_test.go") && !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file),
  );
  // Git lists deleted paths. A missing dependency from go list must fail instead.
  return hashFiles(hash, root, inputs, { allowDeleted: true, cache });
}

// Bound open files and buffers, but feed bytes to the hash in path order.
async function hashFiles(hash, root, inputs, { allowDeleted = false, cache } = {}) {
  inputs.sort();
  const batchSize = 64;
  for (let i = 0; i < inputs.length; i += batchSize) {
    const batch = inputs.slice(i, i + batchSize);
    const contents = await Promise.all(
      batch.map(async (file) => {
        if (cache?.has(file)) {
          const cached = cache.get(file);
          if (cached !== MISSING_FILE) return cached;
          if (allowDeleted) return "<deleted>";
        }
        try {
          const bytes = await readFile(path.join(root, file));
          cache?.set(file, bytes);
          return bytes;
        } catch (error) {
          if (allowDeleted && error?.code === "ENOENT") {
            cache?.set(file, MISSING_FILE);
            return "<deleted>";
          }
          throw error;
        }
      }),
    );
    for (const [index, file] of batch.entries()) {
      hash.update(file + "\0");
      hash.update(contents[index]);
      hash.update("\0");
    }
  }
}

function toPosixRelative(from, to) {
  return path.relative(from, to).split(path.sep).join("/");
}

// Hash only actual inputs that can affect the 7 docsOutputs: the complete
// Go/CGO/embed dependency graphs of all 5 generator commands, their go.mod/go.sum
// lockfiles, direct runtime-read sources, generator scripts, formatter configs,
// and build-affecting Go/C/Bun/locale toolchain configuration.
export async function docsInputKey(root, env = process.env, options = {}) {
  const runCommand = options.runCommand ?? commandAsync;
  const canonicalRoot = await realpath(root);
  const sanitizedEnv = docsGeneratorEnvironment(env);
  const commandEnv = options.commandEnv
    ? docsGeneratorEnvironment(options.commandEnv)
    : sanitizedEnv;
  if ((sanitizedEnv.GOWORK && sanitizedEnv.GOWORK !== "off") || sanitizedEnv.GOFLAGS) {
    throw new Error("External workspace or local module replacement has unknown inputs");
  }

  const template =
    '{{if .Module}}{{if .Module.Main}}{{.Dir}}\t{{join .GoFiles "|"}}|{{join .CgoFiles "|"}}|{{join .CFiles "|"}}|{{join .CXXFiles "|"}}|{{join .HFiles "|"}}|{{join .SFiles "|"}}|{{join .SysoFiles "|"}}|{{join .EmbedFiles "|"}}{{end}}{{end}}';
  const ccVersionPromises = new Map();
  const getCcVersion = (cc, cwd) => {
    let promise = ccVersionPromises.get(cc);
    if (!promise) {
      promise = runCommand(cwd, cc, ["--version"], commandEnv);
      ccVersionPromises.set(cc, promise);
    }
    return promise;
  };

  // Run independent Go metadata and Bun version queries concurrently,
  // then feed the hash in the exact deterministic order below.
  const bunVersionPromise = runCommand(canonicalRoot, "bun", ["--version"], commandEnv);
  const goModulesPromise = Promise.all(
    docsGeneratorModules.map(async ({ directory, targets }) => {
      const cwd = path.join(canonicalRoot, directory);
      const [goEnvJson, goMod, packages, hasVendorTree] = await Promise.all([
        runCommand(cwd, "go", ["env", "-json"], commandEnv),
        readFile(path.join(cwd, "go.mod"), "utf8"),
        runCommand(cwd, "go", ["list", "-deps", "-f", template, ...targets], commandEnv),
        access(path.join(cwd, "vendor", "modules.txt")).then(
          () => true,
          () => false,
        ),
      ]);
      const go = JSON.parse(goEnvJson);
      if (
        (go.GOWORK && go.GOWORK !== "off") ||
        go.GOFLAGS ||
        hasVendorTree ||
        /=>\s*["'`]?(?:\.|\/)/u.test(goMod)
      ) {
        throw new Error(
          "External workspace, vendor tree, or local module replacement has unknown inputs",
        );
      }
      // Hash actual local Go/CGO/embed inputs even when Git ignores them.
      // Unrelated frontend outputs, dev environments, and unimported packages
      // do not participate in these command dependency graphs.
      const inputs = new Set();
      for (const line of packages.split("\n").filter(Boolean)) {
        const [packageDirectory, names] = line.split("\t");
        if (
          !packageDirectory ||
          names === undefined ||
          (packageDirectory !== canonicalRoot &&
            !packageDirectory.startsWith(canonicalRoot + path.sep))
        )
          throw new Error("Unknown local Go dependency");
        for (const name of names.split("|").filter(Boolean)) {
          inputs.add(toPosixRelative(canonicalRoot, path.join(packageDirectory, name)));
        }
      }
      const filteredGo = filterGoEnvForDocsKey(go, sanitizedEnv);
      const ccVersion =
        filteredGo.CGO_ENABLED === "1" ? await getCcVersion(filteredGo.CC, cwd) : null;
      return { directory, go: filteredGo, inputs: [...inputs], ccVersion };
    }),
  );

  const [goModules, bunVersion] = await Promise.all([goModulesPromise, bunVersionPromise]);

  const fileCache = new Map();
  const hash = createHash("sha256");
  hash.update("docs-inputs-v3\0");
  await hashFiles(hash, canonicalRoot, [...docsStaticInputFiles], { cache: fileCache });
  for (const { directory, go, inputs, ccVersion } of goModules) {
    hash.update(directory + "\0");
    await hashFiles(hash, canonicalRoot, inputs, { cache: fileCache });
    hash.update(JSON.stringify(go));
    if (ccVersion !== null) hash.update(ccVersion);
  }
  hash.update(bunVersion);
  hash.update(JSON.stringify(relevantDocsEnvEntries(sanitizedEnv)));
  return hash.digest("hex");
}

export async function cachedDocsInputs({
  root,
  outputRoot = root,
  key,
  generate,
  outputs = docsOutputs,
  directory = process.env.OPENPOST_DOCS_INPUT_CACHE_DIR || path.join(root, ".turbo/docs-inputs"),
  precomputedKey = process.env.OPENPOST_DOCS_INPUT_KEY?.trim() || null,
}) {
  let identity;
  try {
    identity = precomputedKey ?? (await key());
  } catch {
    console.log("Docs inputs: unknown input state, regenerating");
    await generate();
    return "uncached";
  }
  const entry = path.join(directory, `${identity}.json`);
  try {
    const cached = JSON.parse(await readFile(entry, "utf8"));
    if (
      cached.version !== 1 ||
      cached.key !== identity ||
      JSON.stringify(Object.keys(cached.outputs)) !== JSON.stringify(outputs)
    )
      throw new Error("Invalid manifest");
    const verified = outputs.map((file) => {
      const record = cached.outputs[file];
      const bytes = Buffer.from(record.content, "base64");
      if (digest(bytes) !== record.sha256) throw new Error("Corrupt output");
      return [file, bytes];
    });
    await Promise.all(
      verified.map(async ([file, bytes]) => {
        const target = path.join(outputRoot, file);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
      }),
    );
    console.log("Docs inputs: verified cache hit (zero Go generation)");
    return "hit";
  } catch {
    /* Missing, old or corrupt entries always regenerate. */
  }
  await generate();
  // Always recompute the key after generation (even when precomputedKey was
  // used for the initial lookup) so edits made during generation never publish
  // mismatched outputs under a stale key.
  let after;
  try {
    after = await key();
  } catch {
    return "uncached";
  }
  if (after !== identity) return "uncached";
  const outputEntries = await Promise.all(
    outputs.map(async (file) => {
      const bytes = await readFile(path.join(outputRoot, file));
      return [file, { sha256: digest(bytes), content: bytes.toString("base64") }];
    }),
  );
  const records = Object.fromEntries(outputEntries);
  await mkdir(directory, { recursive: true });
  const temporary = `${entry}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ version: 1, key: identity, outputs: records }));
  await rename(temporary, entry);
  console.log("Docs inputs: generated and cached");
  return "miss";
}
