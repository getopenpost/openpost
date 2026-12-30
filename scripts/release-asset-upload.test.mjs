import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function startUploadServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function runUploadScript(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["scripts/release-asset-upload.sh", ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function writeFakeGh(directory, { baseUrl, failViews = 0 }) {
  const fakeGh = join(directory, "gh");
  const calls = join(directory, "calls");

  writeFileSync(
    fakeGh,
    `#!/usr/bin/env bash
set -euo pipefail
calls="${calls}"
if [[ "$1 $2" == "release view" ]]; then
  count="$(grep -c '^view$' "$calls" 2>/dev/null || true)"
  echo view >> "$calls"
  if [[ "$count" -lt ${failViews} ]]; then
    exit 1
  fi
  printf 'true\\tfalse\\tv9.9.9\\t4242\\n'
  exit 0
fi
if [[ "$1" == "api" ]]; then
  shift
  method="GET"
  endpoint=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -X) method="$2"; shift 2 ;;
      --paginate) shift ;;
      --jq) shift 2 ;;
      *) endpoint="$1"; shift ;;
    esac
  done
  printf 'api %s %s\\n' "$method" "$endpoint" >> "$calls"
  if [[ "$method" == "GET" && "$endpoint" == "repos/openpost/test/releases/4242" ]]; then
    printf '{"id":4242,"tag_name":"v9.9.9","draft":true,"prerelease":false,"upload_url":"${baseUrl}/releases/4242/assets{?name,label}"}\\n'
    exit 0
  fi
  if [[ "$method" == "GET" && "$endpoint" == "repos/openpost/test/releases/4242/assets?per_page=100" ]]; then
    curl --fail --silent "${baseUrl}/api/assets"
    exit 0
  fi
  if [[ "$method" == "DELETE" && "$endpoint" == repos/openpost/test/releases/assets/* ]]; then
    id="\${endpoint##*/}"
    curl --fail --silent -X DELETE "${baseUrl}/api/assets/\${id}" >/dev/null
    exit 0
  fi
fi
echo "unexpected gh invocation: $*" >&2
exit 2
`,
  );
  chmodSync(fakeGh, 0o755);
  return { calls };
}

function handleApiRoutes(req, res, assets, deletedIds) {
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/api/assets") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(assets));
    return true;
  }
  if (req.method === "DELETE" && url.pathname.startsWith("/api/assets/")) {
    const id = Number(url.pathname.slice("/api/assets/".length));
    const index = assets.findIndex((asset) => asset.id === id);
    if (index >= 0) assets.splice(index, 1);
    deletedIds.push(id);
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

test("draft discovery, clobber deletion, transient errors, and parallel multi-asset uploads work", async () => {
  const directory = mkdtempSync(join(tmpdir(), "openpost-release-upload-"));
  const fileA = join(directory, "openpost-cli-linux-arm64");
  const fileB = join(directory, "openpost-mcp-linux-arm64");
  const fileC = join(directory, "openpost-cli-linux-arm64.sha256");
  writeFileSync(fileA, "cli-binary-bytes-1234567890");
  writeFileSync(fileB, "mcp-binary-bytes-abcdefghij");
  writeFileSync(fileC, "0123456789abcdef  openpost-cli-linux-arm64\n");

  const assets = [{ id: 777, name: "openpost-mcp-linux-arm64", state: "uploaded", size: 5 }];
  const deletedIds = [];
  const attemptsByName = new Map();
  const uploadedPayloads = new Map();

  const server = await startUploadServer((req, res) => {
    if (handleApiRoutes(req, res, assets, deletedIds)) return;
    const url = new URL(req.url, "http://127.0.0.1");
    const name = url.searchParams.get("name");
    assert.equal(req.method, "POST");
    assert.equal(req.headers.authorization, "Bearer test-token");
    assert.equal(req.headers["content-type"], "application/octet-stream");
    assert.ok(Number(req.headers["content-length"]) > 0);

    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const attempt = (attemptsByName.get(name) ?? 0) + 1;
      attemptsByName.set(name, attempt);

      // Fail the first attempt of fileA with a 502 and leave a zombie starter
      // asset behind so retry cleanup deletes it before re-uploading.
      if (name === "openpost-cli-linux-arm64" && attempt === 1) {
        assets.push({ id: 9001, name, state: "starter", size: 0 });
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Bad Gateway" }));
        return;
      }

      uploadedPayloads.set(name, body.toString("utf8"));
      const uploaded = { id: 100 + attempt, name, state: "uploaded", size: body.length };
      assets.push(uploaded);
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify(uploaded));
    });
  });

  try {
    const { calls } = writeFakeGh(directory, { baseUrl: server.baseUrl, failViews: 2 });

    const result = await runUploadScript([fileA, fileB, fileC], {
      GH_TOKEN: "test-token",
      GITHUB_REF_NAME: "v9.9.9",
      GITHUB_REPOSITORY: "openpost/test",
      OPENPOST_RELEASE_ASSET_CONCURRENCY: "2",
      OPENPOST_RELEASE_ASSET_RETRY_DELAY_SECONDS: "0",
      OPENPOST_RELEASE_ASSET_SPEED_LIMIT_BYTES: "0",
      PATH: `${directory}:${process.env.PATH}`,
    });

    assert.equal(result.status, 0, result.stderr);
    const log = readFileSync(calls, "utf8");
    assert.equal(log.match(/^view$/gmu)?.length, 3);
    assert.ok(deletedIds.includes(777), `expected existing asset 777 deleted: ${deletedIds}`);
    assert.ok(
      deletedIds.includes(9001),
      `expected zombie starter asset 9001 deleted: ${deletedIds}`,
    );
    assert.equal(attemptsByName.get("openpost-cli-linux-arm64"), 2);
    assert.equal(attemptsByName.get("openpost-mcp-linux-arm64"), 1);
    assert.equal(attemptsByName.get("openpost-cli-linux-arm64.sha256"), 1);
    assert.equal(uploadedPayloads.get("openpost-cli-linux-arm64"), "cli-binary-bytes-1234567890");
    assert.equal(uploadedPayloads.get("openpost-mcp-linux-arm64"), "mcp-binary-bytes-abcdefghij");
    assert.equal(
      uploadedPayloads.get("openpost-cli-linux-arm64.sha256"),
      "0123456789abcdef  openpost-cli-linux-arm64\n",
    );
  } finally {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "a hung or stalled asset upload is terminated and retried cleanly",
  { timeout: 20_000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "openpost-release-upload-"));
    const file = join(directory, "openpost-server-windows-amd64.exe");
    writeFileSync(file, "x".repeat(4096));

    const assets = [];
    const deletedIds = [];
    let attempts = 0;
    const server = await startUploadServer((req, res) => {
      if (handleApiRoutes(req, res, assets, deletedIds)) return;
      attempts += 1;
      if (attempts === 1) {
        // Simulate a stalled uploads.github.com edge that never responds.
        req.resume();
        return;
      }
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: 502,
            name: "openpost-server-windows-amd64.exe",
            state: "uploaded",
            size: body.length,
          }),
        );
      });
    });

    try {
      writeFakeGh(directory, { baseUrl: server.baseUrl });
      const result = await runUploadScript([file], {
        GH_TOKEN: "test-token",
        GITHUB_REF_NAME: "v9.9.9",
        GITHUB_REPOSITORY: "openpost/test",
        OPENPOST_RELEASE_ASSET_RETRY_DELAY_SECONDS: "0",
        OPENPOST_RELEASE_ASSET_UPLOAD_TIMEOUT_SECONDS: "1",
        OPENPOST_RELEASE_ASSET_SPEED_LIMIT_BYTES: "0",
        PATH: `${directory}:${process.env.PATH}`,
      });

      assert.equal(result.status, 0, result.stderr);
      assert.equal(attempts, 2);
      assert.match(result.stderr, /timed out or stalled/u);
      assert.match(result.stdout, /Uploaded openpost-server-windows-amd64\.exe \(4096 bytes/u);
    } finally {
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("an incomplete upload response (starter state or size mismatch) is rejected and retried", async () => {
  const directory = mkdtempSync(join(tmpdir(), "openpost-release-upload-"));
  const file = join(directory, "openpost-server-linux-amd64");
  writeFileSync(file, "payload-of-exact-length");

  const assets = [];
  const deletedIds = [];
  let attempts = 0;
  const server = await startUploadServer((req, res) => {
    if (handleApiRoutes(req, res, assets, deletedIds)) return;
    attempts += 1;
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      res.writeHead(201, { "Content-Type": "application/json" });
      if (attempts === 1) {
        res.end(
          JSON.stringify({
            id: 601,
            name: "openpost-server-linux-amd64",
            state: "starter",
            size: body.length,
          }),
        );
        return;
      }
      if (attempts === 2) {
        res.end(
          JSON.stringify({
            id: 602,
            name: "openpost-server-linux-amd64",
            state: "uploaded",
            size: body.length - 1,
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          id: 603,
          name: "openpost-server-linux-amd64",
          state: "uploaded",
          size: body.length,
        }),
      );
    });
  });

  try {
    writeFakeGh(directory, { baseUrl: server.baseUrl });
    const result = await runUploadScript([file], {
      GH_TOKEN: "test-token",
      GITHUB_REF_NAME: "v9.9.9",
      GITHUB_REPOSITORY: "openpost/test",
      OPENPOST_RELEASE_ASSET_RETRY_DELAY_SECONDS: "0",
      OPENPOST_RELEASE_ASSET_SPEED_LIMIT_BYTES: "0",
      PATH: `${directory}:${process.env.PATH}`,
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(attempts, 3);
    assert.match(result.stderr, /unexpected response/u);
  } finally {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "speed-limit abort triggers on a crawling upload and recovers on retry",
  { timeout: 20_000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "openpost-release-upload-"));
    const file = join(directory, "openpost-server-darwin-arm64");
    writeFileSync(file, "z".repeat(8192));

    const assets = [];
    const deletedIds = [];
    let attempts = 0;
    const server = await startUploadServer((req, res) => {
      if (handleApiRoutes(req, res, assets, deletedIds)) return;
      attempts += 1;
      if (attempts === 1) {
        // Accept connection and stall response so average speed stays at 0 B/s
        // beyond speed-time (1s) well before max-time (30s).
        req.resume();
        return;
      }
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: 702,
            name: "openpost-server-darwin-arm64",
            state: "uploaded",
            size: body.length,
          }),
        );
      });
    });

    try {
      writeFakeGh(directory, { baseUrl: server.baseUrl });
      const started = Date.now();
      const result = await runUploadScript([file], {
        GH_TOKEN: "test-token",
        GITHUB_REF_NAME: "v9.9.9",
        GITHUB_REPOSITORY: "openpost/test",
        OPENPOST_RELEASE_ASSET_RETRY_DELAY_SECONDS: "0",
        OPENPOST_RELEASE_ASSET_UPLOAD_TIMEOUT_SECONDS: "30",
        OPENPOST_RELEASE_ASSET_SPEED_LIMIT_BYTES: "100000",
        OPENPOST_RELEASE_ASSET_SPEED_TIME_SECONDS: "1",
        PATH: `${directory}:${process.env.PATH}`,
      });
      const elapsedMs = Date.now() - started;

      assert.equal(result.status, 0, result.stderr);
      assert.equal(attempts, 2);
      assert.ok(
        elapsedMs < 10_000,
        `expected speed-limit abort well before 30s timeout, took ${elapsedMs}ms`,
      );
      assert.match(result.stderr, /timed out or stalled/u);
    } finally {
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("parallel multi-asset upload fails closed when any asset fails permanently", async () => {
  const directory = mkdtempSync(join(tmpdir(), "openpost-release-upload-"));
  const fileOk = join(directory, "openpost-cli-linux-amd64");
  const fileBad = join(directory, "openpost-mcp-linux-amd64");
  writeFileSync(fileOk, "good-bytes");
  writeFileSync(fileBad, "bad-bytes");

  const assets = [];
  const deletedIds = [];
  let badAttempts = 0;
  const server = await startUploadServer((req, res) => {
    if (handleApiRoutes(req, res, assets, deletedIds)) return;
    const name = new URL(req.url, "http://127.0.0.1").searchParams.get("name");
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (name === "openpost-mcp-linux-amd64") {
        badAttempts += 1;
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Internal Server Error" }));
        return;
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: 801, name, state: "uploaded", size: body.length }));
    });
  });

  try {
    writeFakeGh(directory, { baseUrl: server.baseUrl });
    const result = await runUploadScript([fileOk, fileBad], {
      GH_TOKEN: "test-token",
      GITHUB_REF_NAME: "v9.9.9",
      GITHUB_REPOSITORY: "openpost/test",
      OPENPOST_RELEASE_ASSET_CONCURRENCY: "2",
      OPENPOST_RELEASE_ASSET_RETRY_DELAY_SECONDS: "0",
      OPENPOST_RELEASE_ASSET_SPEED_LIMIT_BYTES: "0",
      PATH: `${directory}:${process.env.PATH}`,
    });

    assert.equal(result.status, 1);
    assert.equal(badAttempts, 4);
    assert.match(result.stderr, /failed after 4 attempts: openpost-mcp-linux-amd64/u);
  } finally {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "a slow post-upload HTTP 201 finalization pause longer than early speed-time succeeds on the unfloored fallback attempt",
  { timeout: 25_000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "openpost-release-upload-"));
    const file = join(directory, "openpost-server-linux-amd64");
    writeFileSync(file, "f".repeat(8192));

    const assets = [];
    const deletedIds = [];
    let attempts = 0;
    const server = await startUploadServer((req, res) => {
      if (handleApiRoutes(req, res, assets, deletedIds)) return;
      attempts += 1;
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        // Simulate uploads.github.com accepting 100% of bytes immediately and
        // pausing 2.5s (longer than early speed_time=1s) before returning 201.
        // Attempts 1-2 abort via --speed-limit; attempt 3 disables speed-limit
        // and finishes cleanly.
        const timer = setTimeout(() => {
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: 900 + attempts,
              name: "openpost-server-linux-amd64",
              state: "uploaded",
              size: body.length,
            }),
          );
        }, 2_500);
        res.on("close", () => clearTimeout(timer));
      });
    });

    try {
      writeFakeGh(directory, { baseUrl: server.baseUrl });
      const result = await runUploadScript([file], {
        GH_TOKEN: "test-token",
        GITHUB_REF_NAME: "v9.9.9",
        GITHUB_REPOSITORY: "openpost/test",
        OPENPOST_RELEASE_ASSET_RETRY_DELAY_SECONDS: "0",
        OPENPOST_RELEASE_ASSET_UPLOAD_TIMEOUT_SECONDS: "10",
        OPENPOST_RELEASE_ASSET_SPEED_LIMIT_BYTES: "100000",
        OPENPOST_RELEASE_ASSET_SPEED_TIME_SECONDS: "1",
        PATH: `${directory}:${process.env.PATH}`,
      });

      assert.equal(result.status, 0, result.stderr);
      assert.equal(attempts, 3);
      assert.match(
        result.stdout,
        /Uploaded openpost-server-linux-amd64 \(8192 bytes.*attempt 3\/4\)/u,
      );
    } finally {
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
