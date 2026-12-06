import { describe, expect, test } from "bun:test";
import { planReleaseIdentities, requireReleaseIdentities } from "./release-identities.mjs";

const cliPackage = (version, releaseTag) =>
  `{\n  "name": "@getopenpost/cli",\n  "version": "${version}",\n  "openpost": {\n    "releaseTag": "${releaseTag}"\n  }\n}\n`;
const mobileConfig = (version, code) =>
  `{\n  "expo": {\n    "version": "${version}",\n    "android": {\n      "versionCode": ${code}\n    }\n  }\n}\n`;
const mobilePackage = (version) => `{\n  "name": "mobile",\n  "version": "${version}"\n}\n`;
const versionSource = (version) => `export const CLI_WRAPPER_VERSION = "${version}";\n`;

function inputs(paths, current, previous) {
  return {
    paths,
    tag: "v9.3.0",
    read: (file) => current[file],
    readPrevious: (file) => previous[file],
  };
}

const released = {
  "packages/cli/package.json": cliPackage("0.2.1", "v9.2.1"),
  "packages/cli/src/version.ts": versionSource("0.2.1"),
  "apps/mobile/app.json": mobileConfig("0.2.89", 91),
  "apps/mobile/package.json": mobilePackage("0.2.89"),
};

describe("release identities", () => {
  test("an API contract change advances the CLI pin and the Android build together", () => {
    const { edits, notes } = planReleaseIdentities(
      inputs(["apps/web/openapi.json"], released, released),
    );
    expect(notes).toEqual(["CLI wrapper 0.2.2 pins v9.3.0", "Android 0.2.90 (92)"]);
    expect(JSON.parse(edits["packages/cli/package.json"])).toMatchObject({
      version: "0.2.2",
      openpost: { releaseTag: "v9.3.0" },
    });
    expect(edits["packages/cli/src/version.ts"]).toBe(versionSource("0.2.2"));
    expect(JSON.parse(edits["apps/mobile/app.json"]).expo).toEqual({
      version: "0.2.90",
      android: { versionCode: 92 },
    });
    expect(JSON.parse(edits["apps/mobile/package.json"]).version).toBe("0.2.90");
    expect(() =>
      requireReleaseIdentities(inputs(["apps/web/openapi.json"], released, released)),
    ).toThrow("needs release identities that are not committed");
  });

  test("a server-only change leaves both identities alone", () => {
    const plan = inputs(["apps/server/internal/platform/bluesky.go"], released, released);
    expect(planReleaseIdentities(plan)).toEqual({ edits: {}, notes: [] });
    expect(() => requireReleaseIdentities(plan)).not.toThrow();
  });

  test("keeps a wrapper version already advanced since the last release", () => {
    const current = { ...released, "packages/cli/package.json": cliPackage("0.3.0", "v9.2.1") };
    const { edits } = planReleaseIdentities(inputs(["apps/cli/main.go"], current, released));
    expect(JSON.parse(edits["packages/cli/package.json"])).toMatchObject({
      version: "0.3.0",
      openpost: { releaseTag: "v9.3.0" },
    });
  });

  test("prepared identities pass the tag check", () => {
    const prepared = {
      "packages/cli/package.json": cliPackage("0.2.2", "v9.3.0"),
      "packages/cli/src/version.ts": versionSource("0.2.2"),
      "apps/mobile/app.json": mobileConfig("0.2.90", 92),
      "apps/mobile/package.json": mobilePackage("0.2.90"),
    };
    expect(() =>
      requireReleaseIdentities(inputs(["apps/web/openapi.json"], prepared, released)),
    ).not.toThrow();
  });
});
