import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Review every new file or secure key for sign-out, including interrupted writes.
test("accounts for app-owned storage roots and secure keys", () => {
  const src = join(import.meta.dir, "..");
  const names = new Set<string>();
  for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync(src)) {
    if (file.includes(".test.")) continue;
    const source = readFileSync(join(src, file), "utf8");
    for (const match of source.matchAll(
      /(?:FileSystem\.(?:cache|document)Directory(?: \?\? "")?\}|Paths\.(?:cache|document),\s*[`'"])([^$`'"]+)/g,
    ))
      names.add(match[1]);
    for (const match of source.matchAll(/useRememberedView\(\{[^}]*?key:\s*[`'"]([^$`'"]+)/g))
      names.add(match[1]);
    if (source.includes("expo-secure-store")) {
      for (const match of source.matchAll(
        /(?:const \w+_KEY = |setItemAsync\(|return (?=`))[`'"]([^$`'"]+)/g,
      ))
        names.add(match[1]);
    }
  }
  expect([...names].sort()).toEqual(
    [
      // Cleared with account data or by the identity transaction.
      "composer/",
      "inbox/",
      "start-answers.json",
      "theme-",
      "video-project-captures",
      "openpost.auth.token",
      "openpost.workspace.id",
      "openpost.identity.pending",
      // Temporary attachments, removed when disposed.
      "proxy-media-",
      "review-",
      // Server configuration, preferences and a session-specific build reference.
      "openpost.server.baseUrl",
      "openpost.server.headers",
      "openpost.appearance.preference",
      "openpost.analytics.",
      "openpost.video-projects.allow-cellular.v1",
      "inbox-view-",
      "posts-view-",
      "ideate-build-",
    ].sort(),
  );
});
