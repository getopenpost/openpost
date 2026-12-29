import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assetName, assetTarget } from "./platform";
import {
  downloadUrl,
  explicitBinaryPath,
  parseChecksum,
  releaseTag,
  resolveBinaryPath,
} from "./resolve";

const BINARY = new Uint8Array([7, 7, 7]);
const BINARY_HEX = createHash("sha256").update(BINARY).digest("hex");

function mockFetch(routes: Record<string, Response>): typeof fetch {
  return vi.fn(async (url: string | URL | Request) => {
    const response = routes[String(url)];
    if (!response) return new Response("not found", { status: 404 });
    return response;
  });
}

describe("resolve", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prefers the OPENPOST_CLI_TAG override", () => {
    vi.stubEnv("OPENPOST_CLI_TAG", "v9.9.9");
    expect(releaseTag()).toBe("v9.9.9");
  });

  it("returns explicit binary paths without touching the network", async () => {
    vi.stubEnv("OPENPOST_CLI_BIN", "/usr/local/bin/openpost");
    expect(explicitBinaryPath("openpost-cli")).toBe("/usr/local/bin/openpost");
    const fetch = mockFetch({});
    expect(await resolveBinaryPath({ fetch })).toBe("/usr/local/bin/openpost");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("downloads the pinned release, verifies it and reuses the cached binary", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "openpost-cli-test-"));
    try {
      const { openpost } = JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      );
      const tag = openpost.releaseTag;
      expect(tag).toMatch(/^v\d+\.\d+\.\d+$/);
      const releaseAssets = new Map([
        ["linux-x64", "openpost-cli-linux-amd64"],
        ["linux-arm64", "openpost-cli-linux-arm64"],
        ["darwin-arm64", "openpost-cli-darwin-arm64"],
        ["win32-x64", "openpost-cli-windows-amd64.exe"],
      ]);
      const asset = releaseAssets.get(process.platform + "-" + process.arch);
      if (!asset)
        throw new Error(`No release asset fixture for ${process.platform}-${process.arch}`);
      const url = `https://github.com/getopenpost/openpost/releases/download/${tag}/${asset}`;
      const fetch = mockFetch({
        [url]: new Response(BINARY, { status: 200 }),
        [`${url}.sha256`]: new Response(`${BINARY_HEX}  ${asset}\n`, {
          status: 200,
        }),
      });
      const resolved = await resolveBinaryPath({
        binary: "openpost-cli",
        cacheDir: dir,
        fetch,
      });
      expect(resolved).toBe(path.join(dir, tag, asset));
      expect([...readFileSync(resolved)]).toEqual([...BINARY]);
      // A cached binary short-circuits the network entirely.
      const cached = await resolveBinaryPath({
        binary: "openpost-cli",
        cacheDir: dir,
        fetch: mockFetch({}),
      });
      expect(cached).toBe(resolved);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed on a checksum mismatch", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "openpost-cli-test-"));
    try {
      const tag = "v0.0.9";
      const asset = assetName("openpost-cli", assetTarget());
      const fetch = mockFetch({
        [downloadUrl(tag, asset)]: new Response(BINARY, { status: 200 }),
        [downloadUrl(tag, `${asset}.sha256`)]: new Response(`${"0".repeat(64)}  ${asset}\n`, {
          status: 200,
        }),
      });
      await expect(
        resolveBinaryPath({ binary: "openpost-cli", releaseTag: tag, cacheDir: dir, fetch }),
      ).rejects.toThrow(/Checksum mismatch/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the release predates checksum assets", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "openpost-cli-test-"));
    try {
      const tag = "v0.0.9";
      const asset = assetName("openpost-cli", assetTarget());
      const fetch = mockFetch({
        [downloadUrl(tag, asset)]: new Response(BINARY, { status: 200 }),
      });
      await expect(
        resolveBinaryPath({ binary: "openpost-cli", releaseTag: tag, cacheDir: dir, fetch }),
      ).rejects.toThrow(/Checksum verification is required/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses sha256sum output bound to the asset name", () => {
    const asset = assetName("openpost-cli", assetTarget());
    expect(parseChecksum(`${BINARY_HEX}  ${asset}\n`, asset)).toBe(BINARY_HEX);
    expect(() => parseChecksum("not a checksum\n", asset)).toThrow(/SHA-256/);
    expect(() => parseChecksum(`${BINARY_HEX}  some-other-binary\n`, asset)).toThrow(/SHA-256/);
  });

  it("rejects release tags outside the release shape", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "openpost-cli-test-"));
    try {
      await expect(
        resolveBinaryPath({ binary: "openpost-cli", releaseTag: "latest", cacheDir: dir }),
      ).rejects.toThrow(/expected a release tag/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["missing", "mismatched"])(
    "replaces a cached binary with a %s checksum",
    async (checksum) => {
      const dir = mkdtempSync(path.join(tmpdir(), "openpost-cli-test-"));

      try {
        const tag = "v0.0.9";
        const asset = assetName("openpost-cli", assetTarget());
        const cached = path.join(dir, tag, asset);

        mkdirSync(path.dirname(cached), { recursive: true });
        writeFileSync(cached, new Uint8Array([9, 9, 9]));
        if (checksum === "mismatched") writeFileSync(`${cached}.hex`, `${BINARY_HEX}\n`);
        const fetch = mockFetch({
          [downloadUrl(tag, asset)]: new Response(BINARY, { status: 200 }),
          [downloadUrl(tag, `${asset}.sha256`)]: new Response(`${BINARY_HEX}  ${asset}\n`, {
            status: 200,
          }),
        });
        const resolved = await resolveBinaryPath({
          binary: "openpost-cli",
          releaseTag: tag,
          cacheDir: dir,
          fetch,
        });
        expect(resolved).toBe(cached);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect([...readFileSync(resolved)]).toEqual([...BINARY]);
        expect(readFileSync(`${resolved}.hex`, "utf8").trim()).toBe(BINARY_HEX);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("refuses oversized downloads", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "openpost-cli-test-"));
    try {
      const tag = "v0.0.9";
      const asset = assetName("openpost-cli", assetTarget());
      const fetch = mockFetch({
        [downloadUrl(tag, asset)]: new Response(BINARY, {
          status: 200,
          headers: { "content-length": String(1024 * 1024 * 1024) },
        }),
      });
      await expect(
        resolveBinaryPath({ binary: "openpost-cli", releaseTag: tag, cacheDir: dir, fetch }),
      ).rejects.toThrow(/exceeds/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("install integrity", () => {
  const tag = "v1.2.3";
  const asset = assetName("openpost-cli", assetTarget());
  const url = downloadUrl(tag, asset);
  function fixture() {
    const cacheDir = mkdtempSync(path.join(tmpdir(), "openpost-cli-test-"));
    const directory = path.join(cacheDir, tag);
    mkdirSync(directory);
    const destination = path.join(directory, asset);
    const install = (checksum: Response) =>
      resolveBinaryPath({
        cacheDir,
        releaseTag: tag,
        fetch: mockFetch({
          [url]: new Response(BINARY),
          [url + ".sha256"]: checksum,
        }),
      });
    return {
      directory,
      destination,
      install,
      cleanup: () => rmSync(cacheDir, { recursive: true, force: true }),
    };
  }

  it("accepts binary-mode sha256sum records only for the requested file", () => {
    expect(parseChecksum(BINARY_HEX + " *" + asset, asset)).toBe(BINARY_HEX);
    expect(() => parseChecksum(BINARY_HEX + " *other", asset)).toThrow(/SHA-256/);
  });

  it("stops a chunked checksum response at the byte limit", async () => {
    const { install, cleanup } = fixture();
    const cancel = vi.fn();
    let chunks = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++chunks > 4) controller.close();
        else controller.enqueue(new Uint8Array(64 * 1024));
      },
      cancel,
    });
    try {
      await expect(install(new Response(stream))).rejects.toThrow(/exceeds/);
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      cleanup();
    }
  });

  it("does not bypass verification on a transient checksum failure", async () => {
    const { install, cleanup } = fixture();
    vi.stubEnv("OPENPOST_CLI_ALLOW_UNVERIFIED", "1");
    try {
      await expect(install(new Response(null, { status: 503 }))).rejects.toThrow(/503/);
    } finally {
      vi.unstubAllEnvs();
      cleanup();
    }
  });

  it("removes staged files if the install destination cannot be replaced", async () => {
    const { directory, destination, install, cleanup } = fixture();
    try {
      mkdirSync(destination);
      await expect(install(new Response(BINARY_HEX + "  " + asset))).rejects.toThrow();
      expect(readdirSync(directory)).toEqual([asset]);
    } finally {
      cleanup();
    }
  });

  it.skipIf(process.platform === "win32")("refuses a symlinked checksum sidecar", async () => {
    const { destination, install, cleanup } = fixture();
    try {
      writeFileSync(destination, BINARY, { mode: 0o755 });
      writeFileSync(destination + ".elsewhere", BINARY_HEX);
      symlinkSync(destination + ".elsewhere", destination + ".hex");
      await expect(install(new Response("0".repeat(64) + "  " + asset))).rejects.toThrow(
        /Checksum mismatch/,
      );
    } finally {
      cleanup();
    }
  });
});
