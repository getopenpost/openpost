import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { gzipSync } from "node:zlib";

const temporaryDirectories = [];
afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "openpost-restore-drill-"));
  temporaryDirectories.push(directory);
  const backup = path.join(directory, "backup.sql.gz");
  const evidence = path.join(directory, "evidence", "result.json");
  const transport = path.join(directory, "podman");
  // A stand-in for `podman exec <container> createdb|dropdb|psql`: it keeps
  // the restored dump in a file, fails a dump the way psql -v ON_ERROR_STOP=1
  // does, and answers the drill's count queries from the PostgreSQL catalog
  // counts and row counts below.
  await writeFile(
    transport,
    `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const command = args.find(value => ["createdb", "dropdb", "psql"].includes(value));
const file = ${JSON.stringify(path.join(directory, "restored.sql"))};
const counts = { tables: 12, users: 1, workspaces: 1, publications: 2, media_attachments: 0 };
appendFileSync(${JSON.stringify(path.join(directory, "commands"))}, command + "\\n");
if (command === "createdb") { writeFileSync(file, ""); }
else if (command === "dropdb") { if (existsSync(file)) unlinkSync(file); }
else if (!args.includes("-Atqc")) {
  const dump = await Bun.stdin.text();
  if (!dump.startsWith("CREATE TABLE")) { console.error("ERROR: syntax error"); process.exit(3); }
  writeFileSync(file, dump);
} else {
  const query = args[args.indexOf("-Atqc") + 1];
  if (query.includes("pg_database")) process.exit(0);
  if (!readFileSync(file, "utf8")) { console.error("ERROR: relation does not exist"); process.exit(1); }
  const table = query.match(/FROM (\\w+)$/)?.[1];
  console.log(query.includes("information_schema.tables") ? counts.tables : counts[table]);
}
`,
    { mode: 0o755 },
  );
  await writeFile(backup, gzipSync("CREATE TABLE users (id text PRIMARY KEY);\n"));
  return {
    directory,
    evidence,
    run(extra = {}) {
      return spawnSync("bash", [new URL("./restore-drill.sh", import.meta.url).pathname], {
        encoding: "utf8",
        env: {
          ...process.env,
          OPENPOST_RESTORE_BACKUP: backup,
          OPENPOST_RESTORE_DATABASE: "openpost_restore_drill_20261014_120000",
          OPENPOST_RESTORE_EVIDENCE: evidence,
          PODMAN_BIN: transport,
          ...extra,
        },
      });
    },
  };
}

test("restores a Publication database, reports its inventory, and drops the temporary database", async () => {
  const f = await fixture();
  const result = f.run();

  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("publications=2");
  expect(JSON.parse(await readFile(f.evidence, "utf8"))).toMatchObject({
    status: "passed",
    users: 1,
    publications: 2,
    database_media: 0,
    media_snapshot: "not_checked",
  });
  expect(await Bun.file(path.join(f.directory, "restored.sql")).exists()).toBe(false);
  expect(await readFile(path.join(f.directory, "commands"), "utf8")).toEndWith("dropdb\n");
});

test("cleans up a failed restore without writing successful evidence", async () => {
  const f = await fixture();
  await writeFile(path.join(f.directory, "backup.sql.gz"), gzipSync("invalid SQL;"));
  const result = f.run();
  expect(result.status).not.toBe(0);
  expect(await Bun.file(f.evidence).exists()).toBe(false);
  expect(await Bun.file(path.join(f.directory, "restored.sql")).exists()).toBe(false);
});
