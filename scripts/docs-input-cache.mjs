import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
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

// These generators use explicit dev/schema versions and produce no deployed
// runtime identity. Keep CI/deployment identity out of both execution and keys.
export function docsGeneratorEnvironment(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !/^(?:GITHUB_|CF_|VITE_|OPENPOST_RELEASE_VERSION$)/u.test(name),
    ),
  );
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

// Deliberately conservative: include all server/CLI files (including embeds),
// configuration and generator helpers, not just a hand-maintained import list.
export async function docsInputKey(root, env = process.env) {
  const commandEnv = docsGeneratorEnvironment();
  const template =
    '{{if .Module}}{{if .Module.Main}}{{.Dir}}\t{{join .GoFiles "|"}}|{{join .CgoFiles "|"}}|{{join .CFiles "|"}}|{{join .CXXFiles "|"}}|{{join .HFiles "|"}}|{{join .SFiles "|"}}|{{join .SysoFiles "|"}}|{{join .EmbedFiles "|"}}{{end}}{{end}}';
  const ccVersionPromises = new Map();
  const getCcVersion = (cc, cwd) => {
    let promise = ccVersionPromises.get(cc);
    if (!promise) {
      promise = commandAsync(cwd, cc, ["--version"], commandEnv);
      ccVersionPromises.set(cc, promise);
    }
    return promise;
  };

  // Run independent git, Go metadata, and Bun version queries concurrently,
  // then feed the hash in the exact deterministic order below.
  const filesPromise = commandAsync(
    root,
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "apps/server",
      "apps/cli",
      "config",
      "scripts",
      "package.json",
      "bun.lock",
      "bunfig.toml",
      ".oxfmtrc.json",
      "apps/web/.oxfmtrc.json",
      "go.work",
      "go.work.sum",
    ],
    commandEnv,
  );
  const bunVersionPromise = commandAsync(root, "bun", ["--version"], commandEnv);
  const goModulesPromise = Promise.all(
    ["apps/server", "apps/cli"].map(async (directory) => {
      const cwd = path.join(root, directory);
      const targets =
        directory === "apps/server"
          ? ["./cmd/openpost-openapi", "./cmd/openpost-media-limits"]
          : ["./cmd/openpost-docs"];
      const [goEnvJson, goMod, packages] = await Promise.all([
        commandAsync(cwd, "go", ["env", "-json"], commandEnv),
        readFile(path.join(cwd, "go.mod"), "utf8"),
        commandAsync(cwd, "go", ["list", "-deps", "-f", template, ...targets], commandEnv),
      ]);
      const go = JSON.parse(goEnvJson);
      if (go.GOWORK || go.GOFLAGS || /=>\s*(?:\.|\/)/u.test(goMod)) {
        throw new Error("External workspace or local module replacement has unknown inputs");
      }
      // Hash actual local Go/CGO/embed inputs even when Git ignores them.
      // Unrelated frontend outputs, dev environments and scratch packages do
      // not participate in these command dependency graphs.
      const inputs = new Set();
      for (const line of packages.split("\n").filter(Boolean)) {
        const [packageDirectory, names] = line.split("\t");
        if (
          !packageDirectory ||
          names === undefined ||
          !packageDirectory.startsWith(root + path.sep)
        )
          throw new Error("Unknown local Go dependency");
        for (const name of names.split("|").filter(Boolean))
          inputs.add(path.relative(root, path.join(packageDirectory, name)));
      }
      // Go chooses a fresh compiler scratch directory for every env probe.
      // Its prefix-map target is stable and this path never reaches outputs.
      go.GOGCCFLAGS = go.GOGCCFLAGS.replace(
        /-ffile-prefix-map=\S*go-build\d+=/gu,
        "-ffile-prefix-map=<go-build>=",
      );
      const ccVersion = go.CGO_ENABLED === "1" ? await getCcVersion(go.CC, cwd) : null;
      return { go, inputs: [...inputs], ccVersion };
    }),
  );

  const [files, goModules, bunVersion] = await Promise.all([
    filesPromise,
    goModulesPromise,
    bunVersionPromise,
  ]);

  const fileCache = new Map();
  const hash = createHash("sha256");
  hash.update("docs-inputs-v2\0");
  await hashSourceFiles(hash, root, [...new Set(files.split("\0").filter(Boolean))], fileCache);
  for (const { go, inputs, ccVersion } of goModules) {
    await hashFiles(hash, root, inputs, { cache: fileCache });
    hash.update(JSON.stringify(go));
    if (ccVersion !== null) hash.update(ccVersion);
  }
  hash.update(bunVersion);
  // Hash remaining generator configuration, including new OpenPost settings.
  // Runtime artifact provenance remains in the consuming build, never here.
  env = docsGeneratorEnvironment(env);
  const names = Object.keys(env)
    .filter((name) =>
      /^(?:OPENPOST_|VITE_|GITHUB_|CF_|GO|CGO|CC$|CXX$|CFLAGS$|CPPFLAGS$|LDFLAGS$|SOURCE_DATE_EPOCH$|TZ$|LANG$|LC_)/u.test(
        name,
      ),
    )
    .sort();
  hash.update(JSON.stringify(names.map((name) => [name, env[name]])));
  return hash.digest("hex");
}

export async function cachedDocsInputs({
  root,
  key,
  generate,
  outputs = docsOutputs,
  directory = process.env.OPENPOST_DOCS_INPUT_CACHE_DIR || path.join(root, ".turbo/docs-inputs"),
}) {
  const precomputedKey = process.env.OPENPOST_DOCS_INPUT_KEY?.trim() || null;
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
        const target = path.join(root, file);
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
  // Never associate outputs with inputs that changed during generation.
  let after;
  try {
    after = precomputedKey ?? (await key());
  } catch {
    return "uncached";
  }
  if (after !== identity) return "uncached";
  const outputEntries = await Promise.all(
    outputs.map(async (file) => {
      const bytes = await readFile(path.join(root, file));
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
