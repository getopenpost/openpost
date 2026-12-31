import assert from "node:assert/strict";
import { describe, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  cachedDocsInputs,
  docsGeneratorEnvironment,
  docsGeneratorModules,
  docsInputKey,
  docsOutputs,
  docsStaticInputFiles,
  filterGoEnvForDocsKey,
  relevantDocsEnvEntries,
} from "./docs-input-cache.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");

const defaultGoEnv = {
  AR: "ar",
  CC: "clang",
  CGO_CFLAGS: "-O2 -g",
  CGO_CPPFLAGS: "",
  CGO_CXXFLAGS: "-O2 -g",
  CGO_ENABLED: "1",
  CGO_FFLAGS: "-O2 -g",
  CGO_LDFLAGS: "-O2 -g",
  CXX: "clang++",
  GCCGO: "gccgo",
  GO111MODULE: "",
  GO386: "",
  GOAMD64: "v1",
  GOARCH: "amd64",
  GOARM: "",
  GOARM64: "",
  GOAUTH: "netrc",
  GOBIN: "/home/runner/go/bin",
  GOCACHE: "/home/runner/.cache/go-build",
  GOCACHEPROG: "",
  GODEBUG: "",
  GOENV: "/home/runner/.config/go/env",
  GOEXE: "",
  GOEXPERIMENT: "",
  GOFIPS140: "off",
  GOFLAGS: "",
  GOGCCFLAGS:
    "-fPIC -m64 -pthread -Wl,--no-gc-sections -fmessage-length=0 -ffile-prefix-map=/tmp/go-build1173071884=/tmp/go-build -gno-record-gcc-switches",
  GOHOSTARCH: "amd64",
  GOHOSTOS: "linux",
  GOINSECURE: "",
  GOMIPS: "",
  GOMIPS64: "",
  GOMOD: "/home/runner/work/openpost/openpost/apps/server/go.mod",
  GOMODCACHE: "/home/runner/go/pkg/mod",
  GONOPROXY: "",
  GONOSUMDB: "",
  GOOS: "linux",
  GOPACKAGESDRIVER: "",
  GOPATH: "/home/runner/go",
  GOPPC64: "",
  GOPRIVATE: "",
  GOPROXY: "https://proxy.golang.org,direct",
  GORISCV64: "",
  GOROOT: "/opt/hostedtoolcache/go/1.27.5/x64",
  GOSUMDB: "sum.golang.org",
  GOTELEMETRY: "local",
  GOTELEMETRYDIR: "/home/runner/.config/go/telemetry",
  GOTMPDIR: "",
  GOTOOLCHAIN: "auto",
  GOTOOLDIR: "/opt/hostedtoolcache/go/1.27.5/x64/pkg/tool/linux_amd64",
  GOVCS: "",
  GOVERSION: "go1.27.5",
  GOWASM: "",
  GOWORK: "",
  PKG_CONFIG: "pkg-config",
};

async function createFixtureRepo() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "docs-input-fixture-")));
  const files = {
    ".oxfmtrc.json": '{"printWidth":100}\n',
    "apps/web/.oxfmtrc.json": '{"useTabs":true}\n',
    "scripts/docs-input-cache.mjs": "// cache helper\n",
    "scripts/sync-docs-openapi.mjs": "// sync helper\n",
    "scripts/check-marketing-route-manifest.mjs": "// unrelated script\n",
    "config/public-brand.json": '{"name":"OpenPost"}\n',
    "package.json": '{"name":"openpost","devDependencies":{"tar":"8.2.3"}}\n',
    "bun.lock": "# lockfile v1\n",
    "bunfig.toml": '[install]\nlinker = "hoisted"\n',
    "apps/server/go.mod": "module example.com/server\n\ngo 1.21\n",
    "apps/server/go.sum": "// server sum\n",
    "apps/server/internal/api/routes.go":
      'package api\n\nimport _ "example.com/server/internal/api/handlers"\n\nconst Version = "1.0.0"\n',
    "apps/server/internal/api/handlers/media.go":
      "package handlers\n\nconst MaxMediaUploadBytes int64 = 50 * 1024 * 1024\n",
    "apps/server/internal/api/handlers/mcp.go":
      'package handlers\n\nimport _ "embed"\n\n//go:embed mcp_video_commands.json\nvar MCPVideoCommands []byte\n',
    "apps/server/internal/api/handlers/mcp_video_commands.json": '{"commands":["trim"]}\n',
    "apps/server/internal/capabilities/catalog.go":
      "package capabilities\n\nconst DefaultLimit = 10\n",
    "apps/server/internal/config/settings.go": 'package config\n\nconst DefaultPort = "8080"\n',
    "apps/server/internal/unrelated/worker.go": "package unrelated\n\nconst Unused = 1\n",
    "apps/server/cmd/openpost-openapi/main.go":
      'package main\n\nimport _ "example.com/server/internal/api"\n\nfunc main() {}\n',
    "apps/server/cmd/openpost-media-limits/main.go":
      'package main\n\nimport _ "example.com/server/internal/capabilities"\n\nfunc main() {}\n',
    "apps/server/cmd/openpost-settings-reference/main.go":
      'package main\n\nimport _ "example.com/server/internal/config"\n\nfunc main() {}\n',
    "apps/server/cmd/openpost-mcp-tools/main.go":
      'package main\n\nimport _ "example.com/server/internal/api/handlers"\n\nfunc main() {}\n',
    "apps/cli/go.mod": "module example.com/cli\n\ngo 1.21\n",
    "apps/cli/go.sum": "// cli sum\n",
    "apps/cli/internal/commands/root.go": 'package commands\n\nconst Use = "openpost"\n',
    "apps/cli/cmd/openpost-docs/main.go":
      'package main\n\nimport _ "example.com/cli/internal/commands"\n\nfunc main() {}\n',
    "apps/cli/cmd/openpost/main.go": "package main\n\nfunc main() {}\n",
  };
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = path.join(root, relativePath);
      await mkdir(path.dirname(fullPath), { recursive: true });
      await writeFile(fullPath, content);
    }),
  );
  return root;
}

function makeStubRunCommand(
  root,
  {
    goEnvOverrides = {},
    bunVersion = "1.5.0\n",
    ccVersion = "clang version 18.0.0\n",
    extraServerPackages = [],
  } = {},
) {
  return async (cwd, program, args) => {
    if (program === "bun" && args[0] === "--version") return bunVersion;
    if (program === "go" && args[0] === "env" && args[1] === "-json") {
      return JSON.stringify({
        ...defaultGoEnv,
        GOMOD: path.join(cwd, "go.mod"),
        ...goEnvOverrides,
      });
    }
    if (program === "go" && args[0] === "list") {
      if (cwd === path.join(root, "apps/server")) {
        const lines = [
          `${path.join(root, "apps/server/cmd/openpost-openapi")}\tmain.go|||||||`,
          `${path.join(root, "apps/server/cmd/openpost-media-limits")}\tmain.go|||||||`,
          `${path.join(root, "apps/server/cmd/openpost-settings-reference")}\tmain.go|||||||`,
          `${path.join(root, "apps/server/cmd/openpost-mcp-tools")}\tmain.go|||||||`,
          `${path.join(root, "apps/server/internal/api")}\troutes.go|||||||`,
          `${path.join(root, "apps/server/internal/api/handlers")}\tmedia.go|mcp.go|||||||mcp_video_commands.json`,
          `${path.join(root, "apps/server/internal/capabilities")}\tcatalog.go|||||||`,
          `${path.join(root, "apps/server/internal/config")}\tsettings.go|||||||`,
          ...extraServerPackages,
        ];
        return `${lines.join("\n")}\n`;
      }
      if (cwd === path.join(root, "apps/cli")) {
        return [
          `${path.join(root, "apps/cli/cmd/openpost-docs")}\tmain.go|||||||`,
          `${path.join(root, "apps/cli/internal/commands")}\troot.go|||||||`,
        ].join("\n");
      }
    }
    if (args[0] === "--version") return ccVersion;
    throw new Error(`Unexpected command in stub: ${program} ${args.join(" ")}`);
  };
}

describe("docsGeneratorEnvironment", () => {
  test("strips CI, deployment, Vite, and all OPENPOST_* variables while preserving toolchain and locale vars", () => {
    const cleaned = docsGeneratorEnvironment({
      PATH: "/usr/bin",
      GOCACHE: "/home/runner/.cache/go-build",
      GOMODCACHE: "/home/runner/go/pkg/mod",
      GOPATH: "/home/runner/go",
      GOOS: "linux",
      GOARCH: "amd64",
      GOTOOLCHAIN: "auto",
      CGO_ENABLED: "1",
      CC: "gcc",
      CFLAGS: "-O2",
      TZ: "UTC",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      SOURCE_DATE_EPOCH: "1700000000",
      UNDEFINED_VAR: undefined,
      GITHUB_SHA: "deadbeef",
      GITHUB_RUN_ID: "12345",
      CF_PAGES_COMMIT_SHA: "deadbeef",
      VITE_OPENPOST_REVISION: "deadbeef",
      VITE_POSTHOG_PROJECT_TOKEN: "phc_fixture",
      OPENPOST_RELEASE_VERSION: "9.49.0",
      OPENPOST_SECRET_SCAN_BASE: "aaaa1111",
      OPENPOST_SECRET_SCAN_HEAD: "bbbb2222",
      OPENPOST_CHANGELOG_BASE: "aaaa1111",
      OPENPOST_CHANGELOG_HEAD: "bbbb2222",
      OPENPOST_CHANGELOG_ENFORCE: "1",
      OPENPOST_MARKETING_POSTHOG_PROJECT_TOKEN: "phc_prod",
      OPENPOST_MARKETING_POSTHOG_API_HOST: "https://cool.openpo.st",
      OPENPOST_MARKETING_POSTHOG_UI_HOST: "https://eu.posthog.com",
      OPENPOST_AOT: "1",
      OPENPOST_AOT_CACHE_DIR: "/tmp/aot",
      OPENPOST_PUBLIC_ARTIFACTS_PREBUILT: "1",
      OPENPOST_DOCS_INPUT_CACHE_DIR: "/tmp/docs-inputs",
      OPENPOST_DOCS_INPUT_KEY: "abc123",
      OPENPOST_SKIP_POSTINSTALL: "1",
      OPENPOST_CONTRACTS_FORCE: "1",
      OPENPOST_EDITION: "cloud",
    });

    assert.equal(cleaned.PATH, "/usr/bin");
    assert.equal(cleaned.GOCACHE, "/home/runner/.cache/go-build");
    assert.equal(cleaned.GOMODCACHE, "/home/runner/go/pkg/mod");
    assert.equal(cleaned.GOOS, "linux");
    assert.equal(cleaned.GOTOOLCHAIN, "auto");
    assert.equal(cleaned.CGO_ENABLED, "1");
    assert.equal(cleaned.TZ, "UTC");
    assert.equal("UNDEFINED_VAR" in cleaned, false);
    for (const key of Object.keys(cleaned)) {
      assert.doesNotMatch(key, /^(?:GITHUB_|CF_|VITE_|OPENPOST_)/u);
    }
  });
});

describe("filterGoEnvForDocsKey & relevantDocsEnvEntries", () => {
  test("ignores runner/machine paths and normalizes scratch prefix maps and GOWORK=off", () => {
    const runnerA = filterGoEnvForDocsKey(defaultGoEnv, {
      GOCACHE: "/home/runner-a/.cache/go-build",
      GOMODCACHE: "/home/runner-a/go/pkg/mod",
      GOPATH: "/home/runner-a/go",
      GOTOOLCHAIN: "auto",
      GOWORK: "off",
      OPENPOST_SECRET_SCAN_BASE: "sha-a",
    });
    const runnerB = filterGoEnvForDocsKey(
      {
        ...defaultGoEnv,
        GOMOD: "/Users/dev/worktree-b/apps/server/go.mod",
        GOCACHE: "/Users/dev/Library/Caches/go-build",
        GOMODCACHE: "/Users/dev/go/pkg/mod",
        GOPATH: "/Users/dev/go",
        GOBIN: "/Users/dev/go/bin",
        GOENV: "/Users/dev/.config/go/env",
        GOROOT: "/Users/dev/sdk/go1.27.5",
        GOTOOLDIR: "/Users/dev/sdk/go1.27.5/pkg/tool/linux_amd64",
        GOTMPDIR: "/var/folders/tmp-b",
        GOTELEMETRY: "off",
        GOTELEMETRYDIR: "/Users/dev/telemetry",
        GOPROXY: "off",
        GOSUMDB: "off",
        GOGCCFLAGS:
          "-fPIC -m64 -pthread -Wl,--no-gc-sections -fmessage-length=0 -ffile-prefix-map=/var/folders/jf/mychl/T/go-build99887766=/tmp/go-build -gno-record-gcc-switches",
      },
      {
        GOCACHE: "/tmp/other-gocache",
        OPENPOST_PUBLIC_ARTIFACTS_PREBUILT: "1",
      },
    );

    assert.deepEqual(runnerA, runnerB);
    assert.equal("GOMOD" in runnerA, false);
    assert.equal("GOCACHE" in runnerA, false);
    assert.equal("GOMODCACHE" in runnerA, false);
    assert.equal("GOPATH" in runnerA, false);
    assert.equal("GOROOT" in runnerA, false);
    assert.equal("GOTMPDIR" in runnerA, false);
  });

  test("captures build-affecting Go and extra environment overrides", () => {
    const base = filterGoEnvForDocsKey(defaultGoEnv, {});
    assert.notDeepEqual(filterGoEnvForDocsKey(defaultGoEnv, { GOTOOLCHAIN: "go1.27.5" }), base);
    assert.notDeepEqual(filterGoEnvForDocsKey(defaultGoEnv, { CGO_ENABLED: "0" }), base);
    assert.notDeepEqual(filterGoEnvForDocsKey(defaultGoEnv, { GOOS: "darwin" }), base);
    assert.notDeepEqual(filterGoEnvForDocsKey(defaultGoEnv, { GOEXPERIMENT: "arenas" }), base);
    assert.deepEqual(
      relevantDocsEnvEntries({
        OPENPOST_SECRET_SCAN_BASE: "aaa",
        GOCACHE: "/tmp/go-build",
        TZ: "UTC",
        CFLAGS: "-O3",
        LC_ALL: "C",
      }),
      [
        ["CFLAGS", "-O3"],
        ["LC_ALL", "C"],
        ["TZ", "UTC"],
      ],
    );
  });
});

describe("cachedDocsInputs", () => {
  test("restores verified outputs into outputRoot, invalidates changed inputs, and fails closed on corruption or errors", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "docs-inputs-root-"));
    const outputRoot = await mkdtemp(path.join(os.tmpdir(), "docs-inputs-out-"));
    const cacheDirectory = path.join(root, ".turbo/docs-inputs");
    let input = "source-a-toolchain-a";
    let calls = 0;
    const options = {
      root,
      outputRoot,
      directory: cacheDirectory,
      precomputedKey: null,
      outputs: ["nested/result.txt"],
      key: async () => input,
      generate: async () => {
        calls += 1;
        const target = path.join(outputRoot, "nested/result.txt");
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, `expected-${calls}`);
      },
    };
    try {
      assert.equal(await cachedDocsInputs(options), "miss");
      assert.equal(calls, 1);
      // Root must remain untouched when outputRoot is separate.
      await assert.rejects(readFile(path.join(root, "nested/result.txt")));

      await rm(path.join(outputRoot, "nested/result.txt"));
      assert.equal(await cachedDocsInputs(options), "hit");
      assert.equal(
        await readFile(path.join(outputRoot, "nested/result.txt"), "utf8"),
        "expected-1",
      );
      assert.equal(calls, 1);

      input = "source-b-toolchain-a";
      assert.equal(await cachedDocsInputs(options), "miss");
      assert.equal(calls, 2);

      // Corrupt cached content -> must detect SHA mismatch and regenerate.
      const entry = path.join(cacheDirectory, `${input}.json`);
      const manifest = JSON.parse(await readFile(entry, "utf8"));
      manifest.outputs["nested/result.txt"].content = Buffer.from("corrupted").toString("base64");
      await writeFile(entry, JSON.stringify(manifest));
      assert.equal(await cachedDocsInputs(options), "miss");
      assert.equal(calls, 3);

      // Unknown input state -> fail closed to uncached.
      assert.equal(
        await cachedDocsInputs({
          ...options,
          key: async () => {
            throw new Error("unknown toolchain");
          },
        }),
        "uncached",
      );
      assert.equal(calls, 4);

      // Generator failure -> never publish cache entry.
      await assert.rejects(
        cachedDocsInputs({
          ...options,
          key: async () => "failure-key",
          generate: async () => {
            throw new Error("generator failed");
          },
        }),
        /generator failed/u,
      );
      assert.equal((await readdir(cacheDirectory)).includes("failure-key.json"), false);

      // Inputs mutating during generation -> never publish cache entry.
      let version = 0;
      assert.equal(
        await cachedDocsInputs({
          ...options,
          key: async () => `drifting-${version++}`,
        }),
        "uncached",
      );
      assert.equal((await readdir(cacheDirectory)).includes("drifting-0.json"), false);

      // TOCTOU regression: even with precomputedKey, cachedDocsInputs must
      // recompute key() after generate() and refuse to publish if inputs changed.
      let currentHash = "v1";
      let hashChecks = 0;
      assert.equal(
        await cachedDocsInputs({
          ...options,
          precomputedKey: "v1",
          key: async () => {
            hashChecks += 1;
            return currentHash;
          },
          generate: async () => {
            calls += 1;
            currentHash = "v2";
            const target = path.join(outputRoot, "nested/result.txt");
            await mkdir(path.dirname(target), { recursive: true });
            await writeFile(target, "mutated-output");
          },
        }),
        "uncached",
      );
      assert.equal(hashChecks, 1);
      assert.equal((await readdir(cacheDirectory)).includes("v1.json"), false);

      // When precomputedKey still matches after generate(), it caches and
      // subsequent hits skip calling key().
      let stableCalls = 0;
      assert.equal(
        await cachedDocsInputs({
          ...options,
          precomputedKey: "stable",
          key: async () => {
            stableCalls += 1;
            return "stable";
          },
        }),
        "miss",
      );
      assert.equal(stableCalls, 1);
      assert.equal((await readdir(cacheDirectory)).includes("stable.json"), true);
      assert.equal(
        await cachedDocsInputs({
          ...options,
          precomputedKey: "stable",
          key: async () => {
            stableCalls += 1;
            return "stable";
          },
        }),
        "hit",
      );
      assert.equal(stableCalls, 1);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outputRoot, { recursive: true, force: true });
    }
  });
});

describe("docsInputKey", () => {
  test("includes all 5 docs generator commands across server and CLI", () => {
    const serverTargets = docsGeneratorModules.find((m) => m.directory === "apps/server")?.targets;
    const cliTargets = docsGeneratorModules.find((m) => m.directory === "apps/cli")?.targets;
    assert.deepEqual(serverTargets, [
      "./cmd/openpost-openapi",
      "./cmd/openpost-media-limits",
      "./cmd/openpost-settings-reference",
      "./cmd/openpost-mcp-tools",
    ]);
    assert.deepEqual(cliTargets, ["./cmd/openpost-docs"]);
    assert.equal(docsOutputs.length, 7);
    assert.ok(docsStaticInputFiles.includes("apps/server/internal/api/handlers/media.go"));
    assert.ok(docsStaticInputFiles.includes("scripts/sync-docs-openapi.mjs"));
    assert.ok(docsStaticInputFiles.includes("scripts/docs-input-cache.mjs"));
  });

  test("produces the exact same key across non-affecting CI/job env vars, Go cache paths, and unrelated files", async () => {
    const root = await createFixtureRepo();
    try {
      const stub = makeStubRunCommand(root);
      const cleanEnv = { PATH: "/usr/bin", LANG: "C.UTF-8" };
      const baseline = await docsInputKey(root, cleanEnv, {
        runCommand: stub,
        commandEnv: cleanEnv,
      });

      // Exact same key across all three CI jobs + PR vs main + cache/task env vars.
      const jobEnvs = [
        {
          ...cleanEnv,
          OPENPOST_AOT: "1",
          OPENPOST_AOT_CACHE_DIR: "/home/runner/work/openpost/openpost/.turbo/aot",
          OPENPOST_SECRET_SCAN_BASE: "1111111111111111111111111111111111111111",
          OPENPOST_SECRET_SCAN_HEAD: "2222222222222222222222222222222222222222",
          OPENPOST_CHANGELOG_BASE: "1111111111111111111111111111111111111111",
          OPENPOST_CHANGELOG_HEAD: "2222222222222222222222222222222222222222",
          OPENPOST_CHANGELOG_ENFORCE: "0",
          OPENPOST_DOCS_INPUT_CACHE_DIR: "/tmp/custom-docs-cache",
          OPENPOST_DOCS_INPUT_KEY: "precomputed-other",
          OPENPOST_SKIP_POSTINSTALL: "1",
          OPENPOST_CONTRACTS_FORCE: "1",
          GITHUB_SHA: "2222222222222222222222222222222222222222",
          GITHUB_RUN_ID: "999999",
          GOTOOLCHAIN: "auto",
          GOCACHE: "/home/runner/.cache/go-build",
          GOMODCACHE: "/home/runner/go/pkg/mod",
        },
        {
          ...cleanEnv,
          OPENPOST_MARKETING_POSTHOG_PROJECT_TOKEN: "phc_prod_token",
          OPENPOST_MARKETING_POSTHOG_API_HOST: "https://cool.openpo.st",
          OPENPOST_MARKETING_POSTHOG_UI_HOST: "https://eu.posthog.com",
          VITE_OPENPOST_ENVIRONMENT: "production",
          VITE_OPENPOST_REVISION: "3333333333333333333333333333333333333333",
          VITE_POSTHOG_PROJECT_TOKEN: "phc_prod_token",
          CF_PAGES_COMMIT_SHA: "3333333333333333333333333333333333333333",
          OPENPOST_RELEASE_VERSION: "9.49.0",
          GOCACHE: "/different/cache/go-build",
          GOMODCACHE: "/different/pkg/mod",
          GOPATH: "/different/gopath",
          GOTMPDIR: "/different/tmp",
          GOWORK: "off",
        },
        {
          ...cleanEnv,
          OPENPOST_MARKETING_POSTHOG_PROJECT_TOKEN: "phc_browser_fixture",
          OPENPOST_MARKETING_POSTHOG_API_HOST: "http://127.0.0.1:4322",
          OPENPOST_MARKETING_POSTHOG_UI_HOST: "http://127.0.0.1:4322",
          OPENPOST_PUBLIC_ARTIFACTS_PREBUILT: "1",
          OPENPOST_PUBLIC_ARTIFACTS_REBUILD_PROOF: "0",
          OPENPOST_EDITION: "cloud",
        },
      ];

      for (const variantEnv of jobEnvs) {
        const key = await docsInputKey(root, variantEnv, {
          runCommand: stub,
          commandEnv: cleanEnv,
        });
        assert.equal(key, baseline);
      }

      // Runner-specific paths inside `go env -json` (GOMOD, GOCACHE, GOROOT, GOGCCFLAGS temp dir)
      // must NOT bust the cache.
      const otherRunnerStub = makeStubRunCommand(root, {
        goEnvOverrides: {
          GOCACHE: "/var/cache/runner-2/go-build",
          GOMODCACHE: "/var/cache/runner-2/mod",
          GOPATH: "/var/cache/runner-2/go",
          GOROOT: "/usr/local/go-1.27.5",
          GOTOOLDIR: "/usr/local/go-1.27.5/pkg/tool/linux_amd64",
          GOTMPDIR: "/tmp/runner-2",
          GOTELEMETRYDIR: "/tmp/runner-2/telemetry",
          GOGCCFLAGS:
            "-fPIC -m64 -pthread -Wl,--no-gc-sections -fmessage-length=0 -ffile-prefix-map=/tmp/go-build9876543210=/tmp/go-build -gno-record-gcc-switches",
        },
      });
      assert.equal(
        await docsInputKey(root, cleanEnv, { runCommand: otherRunnerStub, commandEnv: cleanEnv }),
        baseline,
      );

      // Editing unrelated files (other scripts, config/, package.json, bun.lock, bunfig.toml,
      // unimported Go packages) must NOT bust the cache.
      for (const [relativePath, content] of [
        ["scripts/check-marketing-route-manifest.mjs", "// edited unrelated script\n"],
        ["config/public-brand.json", '{"name":"OpenPost Updated"}\n'],
        ["package.json", '{"name":"openpost","devDependencies":{"tar":"9.0.0"}}\n'],
        ["bun.lock", "# lockfile v2\n"],
        ["bunfig.toml", '[install]\nlinker = "isolated"\n'],
        ["apps/server/internal/unrelated/worker.go", "package unrelated\n\nconst Unused = 2\n"],
        ["apps/cli/cmd/openpost/main.go", "package main\n\nfunc main() { println(1) }\n"],
      ]) {
        await writeFile(path.join(root, relativePath), content);
        assert.equal(
          await docsInputKey(root, cleanEnv, { runCommand: stub, commandEnv: cleanEnv }),
          baseline,
          `Editing unrelated file ${relativePath} must not bust docsInputKey`,
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("invalidates key whenever any real Go source, embed, direct read, lockfile, script, formatter config, or relevant env/toolchain changes", async () => {
    const root = await createFixtureRepo();
    try {
      const stub = makeStubRunCommand(root);
      const cleanEnv = { PATH: "/usr/bin", LANG: "C.UTF-8" };
      const baseline = await docsInputKey(root, cleanEnv, {
        runCommand: stub,
        commandEnv: cleanEnv,
      });

      // Every real file input must change the key (fail-closed).
      const realInputEdits = [
        ["apps/server/internal/api/routes.go", 'package api\n\nconst Version = "1.0.1"\n'],
        [
          "apps/server/internal/api/handlers/media.go",
          "package handlers\n\nconst MaxMediaUploadBytes int64 = 100 * 1024 * 1024\n",
        ],
        [
          "apps/server/internal/api/handlers/mcp_video_commands.json",
          '{"commands":["trim","cut"]}\n',
        ],
        [
          "apps/server/internal/capabilities/catalog.go",
          "package capabilities\n\nconst DefaultLimit = 20\n",
        ],
        [
          "apps/server/internal/config/settings.go",
          'package config\n\nconst DefaultPort = "9090"\n',
        ],
        ["apps/cli/internal/commands/root.go", 'package commands\n\nconst Use = "openpost-cli"\n'],
        ["apps/server/go.mod", "module example.com/server\n\ngo 1.22\n"],
        ["apps/server/go.sum", "// server sum updated\n"],
        ["apps/cli/go.mod", "module example.com/cli\n\ngo 1.22\n"],
        ["apps/cli/go.sum", "// cli sum updated\n"],
        ["scripts/sync-docs-openapi.mjs", "// updated generator\n"],
        ["scripts/docs-input-cache.mjs", "// updated cache helper\n"],
        [".oxfmtrc.json", '{"printWidth":80}\n'],
        ["apps/web/.oxfmtrc.json", '{"useTabs":false}\n'],
      ];

      for (const [relativePath, updatedContent] of realInputEdits) {
        const fullPath = path.join(root, relativePath);
        const original = await readFile(fullPath, "utf8");
        await writeFile(fullPath, updatedContent);
        const changed = await docsInputKey(root, cleanEnv, {
          runCommand: stub,
          commandEnv: cleanEnv,
        });
        assert.notEqual(
          changed,
          baseline,
          `Changing real input ${relativePath} MUST invalidate docsInputKey`,
        );
        await writeFile(fullPath, original);
      }

      // Relevant env vars that affect Go compilation or output formatting MUST change the key.
      const relevantEnvVariants = [
        { GOTOOLCHAIN: "go1.27.5" },
        { GOOS: "darwin" },
        { GOARCH: "arm64" },
        { GOEXPERIMENT: "rangefunc" },
        { GODEBUG: "gctrace=1" },
        { CGO_ENABLED: "0" },
        { CC: "gcc-14" },
        { CFLAGS: "-O3" },
        { LDFLAGS: "-s" },
        { TZ: "America/New_York" },
        { LANG: "en_US.UTF-8" },
        { LC_ALL: "C" },
        { SOURCE_DATE_EPOCH: "1700000000" },
      ];
      for (const variant of relevantEnvVariants) {
        const changed = await docsInputKey(
          root,
          { ...cleanEnv, ...variant },
          { runCommand: stub, commandEnv: cleanEnv },
        );
        assert.notEqual(
          changed,
          baseline,
          `Changing relevant env ${JSON.stringify(variant)} MUST invalidate docsInputKey`,
        );
      }

      // Compiler / runtime version changes MUST change the key.
      assert.notEqual(
        await docsInputKey(root, cleanEnv, {
          runCommand: makeStubRunCommand(root, { goEnvOverrides: { GOVERSION: "go1.28.0" } }),
          commandEnv: cleanEnv,
        }),
        baseline,
      );
      assert.notEqual(
        await docsInputKey(root, cleanEnv, {
          runCommand: makeStubRunCommand(root, { ccVersion: "clang version 19.0.0\n" }),
          commandEnv: cleanEnv,
        }),
        baseline,
      );
      assert.notEqual(
        await docsInputKey(root, cleanEnv, {
          runCommand: makeStubRunCommand(root, { bunVersion: "1.5.1\n" }),
          commandEnv: cleanEnv,
        }),
        baseline,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("fails closed on GOFLAGS, active GOWORK, local go.mod replace, external package dir, or missing static input", async () => {
    const root = await createFixtureRepo();
    try {
      const stub = makeStubRunCommand(root);
      const cleanEnv = { PATH: "/usr/bin" };

      await assert.rejects(
        docsInputKey(root, { ...cleanEnv, GOFLAGS: "-tags=dev" }, { runCommand: stub }),
        /unknown inputs/u,
      );
      await assert.rejects(
        docsInputKey(root, { ...cleanEnv, GOWORK: "/tmp/go.work" }, { runCommand: stub }),
        /unknown inputs/u,
      );
      await assert.rejects(
        docsInputKey(root, cleanEnv, {
          runCommand: makeStubRunCommand(root, { goEnvOverrides: { GOFLAGS: "-mod=vendor" } }),
        }),
        /unknown inputs/u,
      );
      await assert.rejects(
        docsInputKey(root, cleanEnv, {
          runCommand: makeStubRunCommand(root, { goEnvOverrides: { GOWORK: "/repo/go.work" } }),
        }),
        /unknown inputs/u,
      );
      await assert.rejects(
        docsInputKey(root, cleanEnv, {
          runCommand: makeStubRunCommand(root, {
            extraServerPackages: ["/outside/module\tfoo.go|||||||"],
          }),
        }),
        /Unknown local Go dependency/u,
      );

      // Local module replacement in go.mod (unquoted and quoted) -> must throw.
      const serverGoMod = path.join(root, "apps/server/go.mod");
      const originalGoMod = await readFile(serverGoMod, "utf8");
      await writeFile(serverGoMod, `${originalGoMod}\nreplace example.com/ext => ../ext\n`);
      await assert.rejects(docsInputKey(root, cleanEnv, { runCommand: stub }), /unknown inputs/u);
      await writeFile(serverGoMod, `${originalGoMod}\nreplace example.com/ext => "./ext"\n`);
      await assert.rejects(docsInputKey(root, cleanEnv, { runCommand: stub }), /unknown inputs/u);
      await writeFile(serverGoMod, originalGoMod);

      // Automatic Go vendor tree (vendor/modules.txt) -> must fail closed.
      const serverVendorDir = path.join(root, "apps/server/vendor");
      await mkdir(serverVendorDir, { recursive: true });
      await writeFile(path.join(serverVendorDir, "modules.txt"), "# example.com/mod v1.0.0\n");
      await assert.rejects(docsInputKey(root, cleanEnv, { runCommand: stub }), /unknown inputs/u);
      await rm(serverVendorDir, { recursive: true, force: true });

      // Missing static input file -> must throw.
      await rm(path.join(root, "apps/server/internal/api/handlers/media.go"));
      await assert.rejects(docsInputKey(root, cleanEnv, { runCommand: stub }));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("passes sanitized caller env to probes and uses filteredGo CGO_ENABLED and CC", async () => {
    const root = await createFixtureRepo();
    try {
      const calls = [];
      const baseStub = makeStubRunCommand(root);
      const recordingStub = async (cwd, program, args, env) => {
        calls.push({ program, args, env });
        return baseStub(cwd, program, args, env);
      };

      // Custom CC with CGO_ENABLED=1: probes must receive sanitized caller env
      // and invoke the overridden compiler (not raw go.CC).
      await docsInputKey(
        root,
        {
          PATH: "/custom/bin",
          CC: "gcc-custom",
          CGO_ENABLED: "1",
          OPENPOST_SECRET_SCAN_BASE: "should-be-stripped",
          GITHUB_SHA: "should-be-stripped",
        },
        { runCommand: recordingStub },
      );
      assert.ok(calls.length > 0);
      for (const call of calls) {
        assert.equal(call.env.PATH, "/custom/bin");
        assert.equal(call.env.CC, "gcc-custom");
        assert.equal("OPENPOST_SECRET_SCAN_BASE" in call.env, false);
        assert.equal("GITHUB_SHA" in call.env, false);
      }
      assert.ok(
        calls.some((call) => call.program === "gcc-custom" && call.args[0] === "--version"),
      );
      assert.equal(
        calls.some((call) => call.program === "clang" && call.args[0] === "--version"),
        false,
      );

      // CGO_ENABLED=0 override: must not probe any C compiler at all.
      calls.length = 0;
      await docsInputKey(
        root,
        { PATH: "/custom/bin", CGO_ENABLED: "0" },
        { runCommand: recordingStub },
      );
      assert.equal(
        calls.some((call) => call.program !== "bun" && call.args[0] === "--version"),
        false,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("real go binary probe tracks imported Go/embed deps and ignores unrelated env/files", async () => {
    if (!Bun.which("go")) return;
    const root = await createFixtureRepo();
    try {
      const baseEnv = { ...process.env };
      const baseline = await docsInputKey(root, baseEnv);
      assert.equal(await docsInputKey(root, baseEnv), baseline);

      // Varying CI/job env vars and Go cache dirs keeps exact same key with real `go`.
      assert.equal(
        await docsInputKey(root, {
          ...baseEnv,
          OPENPOST_SECRET_SCAN_BASE: "aaaa1111",
          OPENPOST_SECRET_SCAN_HEAD: "bbbb2222",
          OPENPOST_CHANGELOG_HEAD: "bbbb2222",
          OPENPOST_MARKETING_POSTHOG_PROJECT_TOKEN: "phc_test",
          OPENPOST_AOT: "1",
          OPENPOST_PUBLIC_ARTIFACTS_PREBUILT: "1",
          OPENPOST_DOCS_INPUT_CACHE_DIR: "/tmp/alt-cache",
          GOCACHE: "/tmp/alt-gocache",
          GOMODCACHE: "/tmp/alt-gomodcache",
        }),
        baseline,
      );

      // Editing an unimported Go package or unrelated script keeps exact same key.
      await writeFile(
        path.join(root, "apps/server/internal/unrelated/worker.go"),
        "package unrelated\n\nconst Unused = 999\n",
      );
      await writeFile(
        path.join(root, "scripts/check-marketing-route-manifest.mjs"),
        "// modified unrelated script\n",
      );
      assert.equal(await docsInputKey(root, baseEnv), baseline);

      // Editing an imported Go file changes the key.
      const routesPath = path.join(root, "apps/server/internal/api/routes.go");
      const originalRoutes = await readFile(routesPath, "utf8");
      await writeFile(routesPath, originalRoutes.replace("1.0.0", "2.0.0"));
      assert.notEqual(await docsInputKey(root, baseEnv), baseline);
      await writeFile(routesPath, originalRoutes);

      // Editing an embedded JSON file changes the key.
      const embedPath = path.join(
        root,
        "apps/server/internal/api/handlers/mcp_video_commands.json",
      );
      await writeFile(embedPath, '{"commands":["trim","split"]}\n');
      assert.notEqual(await docsInputKey(root, baseEnv), baseline);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("real OpenPost repository produces identical key across simulated CI job environments", async () => {
    if (!Bun.which("go")) return;
    // Skip cleanly in environments without matching Go toolchain or module cache
    // (such as CI repository-tests, which runs without actions/setup-go).
    // Do not pass -e: `go list -e` exits 0 even when modules are missing.
    for (const [directory, target] of [
      ["apps/server", "./cmd/openpost-openapi"],
      ["apps/cli", "./cmd/openpost-docs"],
    ]) {
      const probe = Bun.spawnSync(["go", "list", "-deps", target], {
        cwd: path.join(repoRoot, directory),
        env: { ...process.env, GOPROXY: "off" },
        stdout: "pipe",
        stderr: "pipe",
      });
      if (probe.exitCode !== 0) return;
    }

    const baseEnv = {
      ...process.env,
      TZ: "UTC",
      CGO_ENABLED: "1",
    };
    delete baseEnv.GOTOOLCHAIN;

    const publicSiteMain = {
      ...baseEnv,
      OPENPOST_MARKETING_POSTHOG_PROJECT_TOKEN: "phc_prod",
      OPENPOST_MARKETING_POSTHOG_API_HOST: "https://cool.openpo.st",
      OPENPOST_MARKETING_POSTHOG_UI_HOST: "https://eu.posthog.com",
      VITE_OPENPOST_ENVIRONMENT: "production",
      VITE_OPENPOST_REVISION: "1111111111111111111111111111111111111111",
      GITHUB_SHA: "1111111111111111111111111111111111111111",
      GITHUB_RUN_ID: "1001",
    };
    const publicSitePr = {
      ...baseEnv,
      OPENPOST_MARKETING_POSTHOG_PROJECT_TOKEN: "phc_browser_fixture",
      OPENPOST_MARKETING_POSTHOG_API_HOST: "http://127.0.0.1:4322",
      OPENPOST_MARKETING_POSTHOG_UI_HOST: "http://127.0.0.1:4322",
      VITE_OPENPOST_ENVIRONMENT: "ci",
      VITE_OPENPOST_REVISION: "2222222222222222222222222222222222222222",
      GITHUB_SHA: "2222222222222222222222222222222222222222",
      GITHUB_RUN_ID: "1003",
    };
    const publicSiteProof = {
      ...publicSiteMain,
      OPENPOST_PUBLIC_ARTIFACTS_PREBUILT: "1",
      GITHUB_RUN_ID: "1002",
    };
    const webQuality = {
      ...baseEnv,
      OPENPOST_AOT: "1",
      OPENPOST_SECRET_SCAN_BASE: "0000000000000000000000000000000000000000",
      OPENPOST_SECRET_SCAN_HEAD: "1111111111111111111111111111111111111111",
      OPENPOST_CHANGELOG_BASE: "0000000000000000000000000000000000000000",
      OPENPOST_CHANGELOG_HEAD: "1111111111111111111111111111111111111111",
      OPENPOST_CHANGELOG_ENFORCE: "0",
      OPENPOST_DOCS_INPUT_CACHE_DIR: "/tmp/ci-docs-inputs",
      GOTOOLCHAIN: "auto",
      GOCACHE: "/tmp/ci-gocache",
    };

    const [keyMain, keyPr, keyProof, keyQuality, keyChangedTz, keyChangedCgo] = await Promise.all([
      docsInputKey(repoRoot, publicSiteMain),
      docsInputKey(repoRoot, publicSitePr),
      docsInputKey(repoRoot, publicSiteProof),
      docsInputKey(repoRoot, webQuality),
      docsInputKey(repoRoot, { ...publicSiteMain, TZ: "Pacific/Auckland" }),
      docsInputKey(repoRoot, { ...publicSiteMain, CGO_ENABLED: "0" }),
    ]);

    assert.match(keyMain, /^[0-9a-f]{64}$/u);
    assert.equal(keyPr, keyMain);
    assert.equal(keyProof, keyMain);
    assert.equal(keyQuality, keyMain);
    assert.notEqual(keyChangedTz, keyMain);
    assert.notEqual(keyChangedCgo, keyMain);
  });
});
