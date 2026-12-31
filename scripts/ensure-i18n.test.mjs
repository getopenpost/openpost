import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ensureTranslations, staleTranslations } from "./ensure-i18n.mjs";

const locales = ["en", "pt-BR"];

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "openpost-ensure-i18n-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, contents = "") => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents);
  };
  write("package.json", "{}");
  write("bun.lock", "{}");
  write("apps/web/package.json", "{}");
  write("apps/web/project.inlang/settings.json", JSON.stringify({ baseLocale: "en", locales }));
  write("apps/web/project.inlang/paraglide.config.js", "export default {};");
  for (const locale of locales) write(`apps/web/messages/${locale}.json`, "{}");

  let compiles = 0;
  // Like the real compiler, this never rewrites a file whose contents are the same.
  const compile = () => {
    compiles += 1;
    for (const name of ["_index", ...locales]) {
      for (const extension of ["js", "d.ts"]) {
        const file = `apps/web/src/lib/paraglide/messages/${name}.${extension}`;
        if (!statSync(path.join(root, file), { throwIfNoEntry: false })) write(file);
      }
    }
    for (const file of ["messages.js", "runtime.js", "runtime.d.ts"]) {
      write(`apps/web/src/lib/paraglide/${file}`);
    }
  };
  const later = (file) => {
    const time = new Date(Date.now() + 60_000);
    utimesSync(path.join(root, file), time, time);
  };
  return {
    root,
    write,
    later,
    ensure: () => ensureTranslations(root, compile),
    runs: () => compiles,
  };
}

// The compiler's stamp and a file's change time can fall in the same millisecond.
const settle = () => Bun.sleep(5);

test("compiles missing translations once and then reuses them", async (t) => {
  const { root, ensure, runs } = fixture(t);
  await settle();
  assert.match(ensure(), /missing|no such file/);
  assert.equal(staleTranslations(root), null);
  assert.equal(ensure(), null);
  assert.equal(runs(), 1);
});

for (const source of [
  "apps/web/messages/en.json",
  "apps/web/messages/pt-BR.json",
  "apps/web/project.inlang/settings.json",
  "apps/web/project.inlang/paraglide.config.js",
  "apps/web/package.json",
  "package.json",
  "bun.lock",
]) {
  test(`compiles again after ${source} changes`, async (t) => {
    const { root, later, ensure } = fixture(t);
    await settle();
    ensure();
    later(source);
    assert.equal(staleTranslations(root), `${source} is newer`);
  });
}

test("a manifest nobody edited does not compile again, but a catalogue put back does", async (t) => {
  const { root, ensure } = fixture(t);
  const old = new Date(Date.now() - 60_000);
  await settle();
  ensure();
  await settle();

  // An install or a copy changes the file's record, not its contents.
  for (const file of ["package.json", "bun.lock", "apps/web/package.json"]) {
    chmodSync(path.join(root, file), 0o600);
  }
  assert.equal(staleTranslations(root), null);

  // Moving an older catalogue into place keeps its old modification time.
  utimesSync(path.join(root, "apps/web/messages/en.json"), old, old);
  assert.match(staleTranslations(root), /en\.json is newer/u);
});

test("a compile that rewrites nothing still counts as current", async (t) => {
  const { root, write, ensure, runs } = fixture(t);
  await settle();
  ensure();
  await settle();
  write("apps/web/messages/en.json", "{ }");
  await settle();
  assert.equal(ensure(), "apps/web/messages/en.json is newer");
  assert.equal(staleTranslations(root), null);
  assert.equal(runs(), 2);
});

test("an edit made while compiling is picked up next time", async (t) => {
  const { root, write, ensure } = fixture(t);
  await settle();
  ensure();
  await settle();
  write("apps/web/messages/en.json", "{ }");
  await settle();
  ensureTranslations(root, () => {
    Bun.sleepSync(5);
    write("apps/web/messages/en.json", "{  }");
  });
  assert.equal(staleTranslations(root), "apps/web/messages/en.json is newer");
});

test("rejects a production layout, a missing language and unreadable settings", async (t) => {
  const { root, write, ensure } = fixture(t);
  await settle();
  ensure();
  const messages = "apps/web/src/lib/paraglide/messages";
  write(`${messages}/account_heading.js`);
  assert.equal(staleTranslations(root), "the layout is not one module per language");
  rmSync(path.join(root, messages, "account_heading.js"));
  assert.equal(staleTranslations(root), null);
  rmSync(path.join(root, messages, "pt-BR.js"));
  assert.equal(staleTranslations(root), "messages/pt-BR.js is missing");
  write("apps/web/project.inlang/settings.json", "{");
  assert.notEqual(staleTranslations(root), null);
});

test("a failed compile leaves the translations stale", async (t) => {
  const { root, write, ensure } = fixture(t);
  await settle();
  ensure();
  await settle();
  write("apps/web/messages/en.json", "{ }");
  await settle();
  assert.throws(() =>
    ensureTranslations(root, () => {
      throw new Error("generate:i18n failed");
    }),
  );
  assert.equal(staleTranslations(root), "apps/web/messages/en.json is newer");
});

test("a partial compile that writes en.js before failing leaves the translations stale", async (t) => {
  const { root, write, ensure } = fixture(t);
  await settle();
  ensure();
  await settle();
  write("apps/web/messages/en.json", "{ }");
  await settle();
  assert.throws(() =>
    ensureTranslations(root, () => {
      write("apps/web/src/lib/paraglide/messages/en.js", "// partial output");
      throw new Error("generate:i18n failed");
    }),
  );
  assert.equal(staleTranslations(root), "apps/web/messages/en.json is newer");

  // Even on a fresh checkout where all Paraglide outputs were written before throwing,
  // the missing success stamp keeps translations stale.
  const fresh = fixture(t);
  await settle();
  assert.throws(() =>
    ensureTranslations(fresh.root, () => {
      for (const name of ["_index", ...locales]) {
        for (const extension of ["js", "d.ts"]) {
          fresh.write(`apps/web/src/lib/paraglide/messages/${name}.${extension}`);
        }
      }
      for (const file of ["messages.js", "runtime.js", "runtime.d.ts"]) {
        fresh.write(`apps/web/src/lib/paraglide/${file}`);
      }
      throw new Error("generate:i18n failed");
    }),
  );
  assert.equal(staleTranslations(fresh.root), "compile stamp is missing");
});

test("reclaims a stale compile lock left by a dead process", async (t) => {
  const { root, ensure } = fixture(t);
  const lockDir = path.join(root, "node_modules/.cache/openpost-i18n-stamp.lock");
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(path.join(lockDir, "pid"), "999999999\n");
  const past = new Date(Date.now() - 1000);
  utimesSync(lockDir, past, past);
  await settle();
  assert.notEqual(ensure(), null);
  assert.equal(staleTranslations(root), null);
});
