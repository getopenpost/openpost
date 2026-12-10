import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { createWorkspace, registerUser } from "../app/helpers";
import { filmsDirectory } from "./film";

// Terminal demos of the openpost CLI, recorded by VHS against the disposable
// test server. Run `bun run capture:cli-demo -- <tape name>`.
const run = promisify(execFile);
const tapes = resolve("tests/capture/cli");

test.skip(process.env.OPENPOST_CAPTURE_FILMS !== "1", "Run bun run capture:cli-demo.");
test.setTimeout(600_000);

for (const tape of readdirSync(tapes).filter((file) => file !== "settings.tape")) {
  const name = tape.replace(/\.tape$/, "");
  test(name, async ({ request, baseURL }) => {
    const directory = join(filmsDirectory, name);
    const bin = join(filmsDirectory, "cli", "bin");
    await mkdir(bin, { recursive: true });
    await run("go", ["build", "-C", "apps/cli", "-o", join(bin, "openpost"), "./cmd/openpost"], {
      timeout: 300_000,
    });
    const { token } = await registerUser(request, `cli-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, token, "Northwind Coffee");
    expect(workspace.id).toBeTruthy();
    const config = join(directory, "config");
    await rm(config, { recursive: true, force: true });
    await mkdir(config, { recursive: true });
    await run("vhs", [join(tapes, tape), "-o", join(directory, `${name}.mp4`)], {
      timeout: 300_000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        OPENPOST_CONFIG_DIR: config,
        OPENPOST_INSTANCE: baseURL,
        OPENPOST_TOKEN: token,
        OPENPOST_WORKSPACE: workspace.id,
      },
    });
    console.log(`${name} -> ${join(directory, `${name}.mp4`)}`);
  });
}
