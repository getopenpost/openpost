import ts from "typescript";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Parameterized writers are checked where the key is made.
const delegatedWrites = new Map([
  [
    "lib/identity-store.ts:writeValue(key",
    "Rollback reuses keysForTransaction from the same identity writes",
  ],
  ["lib/identity-store.ts:storage.setItemAsync(key", "writeValue receives the identity keys below"],
  [
    "lib/use-remembered-view.ts:SecureStore.setItemAsync(key",
    "useRememberedView callers own the key",
  ],
  [
    "lib/ideate/storage.ts:SecureStore.setItemAsync(key",
    "ideateStorageKey computes the scoped prefix",
  ],
  ["lib/telemetry/index.ts:store.setItemAsync(key", "preferenceKey computes the server prefix"],
]);

function storageNames(source: string, file: string) {
  const names = new Set<string>();
  if (
    !/setItem|mergeItem|multiSet|multiMerge|Paths\.|Directory|useRememberedView|AsyncStorage/.test(
      source,
    )
  )
    return names;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const keys = new Map<string, ts.Expression>();
  function resolve(node?: ts.Expression, depth = 0): string | undefined {
    if (!node || depth > 8) return;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) return node.head.text;
    if (ts.isCallExpression(node)) return resolve(keys.get(node.expression.getText()), depth + 1);
    return resolve(keys.get(node.getText()), depth + 1);
  }
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const value = ts.isArrowFunction(node.initializer) ? node.initializer.body : node.initializer;
      if (!ts.isBlock(value)) keys.set(node.name.getText(), value);
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      const result = node.body?.statements.find(ts.isReturnStatement)?.expression;
      if (result) {
        const name = node.name.text;
        keys.set(name, result);
        if (name === "preferenceKey" || name === "ideateStorageKey") add(result);
      }
    }
    if (
      ts.isTemplateExpression(node) &&
      /^FileSystem\.(cache|document)Directory\b/.test(node.templateSpans[0].expression.getText())
    ) {
      const prefix = node.templateSpans[0].literal.text;
      if (!prefix) throw new Error(file + " has a dynamic storage root");
      names.add(prefix);
    }
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const method = node.expression.getText();
      const [first, second] = node.arguments ?? [];
      if (
        /^(File|Directory)$/.test(method) &&
        first &&
        /^Paths\.(cache|document)$/.test(first.getText())
      )
        add(second);
      if (method === "useRememberedView" && first && ts.isObjectLiteralExpression(first)) {
        const key = first.properties.find((item) => item.name?.getText() === "key");
        add(key && ts.isPropertyAssignment(key) ? key.initializer : undefined);
      }
      if (/(^|\.)(setItemAsync|setItem|mergeItem|multiSet|multiMerge|writeValue)$/.test(method)) {
        const key = method === "writeValue" ? second : first;
        if (!delegatedWrites.has(file + ":" + method + "(" + key?.getText())) add(key);
      }
    }
    ts.forEachChild(node, visit);
  }
  function add(value?: ts.Expression) {
    const key = resolve(value);
    if (!key) throw new Error(file + " has an unresolved storage write: " + value?.getText());
    names.add(key);
  }
  visit(tree);
  return names;
}

test("follows secure keys, native files and AsyncStorage or rejects the write", () => {
  const source = `
    import * as SecureStore from 'expo-secure-store';
    import AsyncStorage from '@react-native-async-storage/async-storage';
    const KEY = "token";
    const NAME = "unpublished";
    const key = (id: string) => \`pending-\${id}\`;
    SecureStore.setItemAsync(KEY, value);
    SecureStore.setItemAsync(key(id), value);
    new File(Paths.document, NAME);
    AsyncStorage.setItem("queue", value);
  `;
  expect([...storageNames(source, "test.ts")].sort()).toEqual([
    "pending-",
    "queue",
    "token",
    "unpublished",
  ]);
  for (const write of [
    "SecureStore.setItemAsync(dynamic(), text)",
    "new File(Paths.cache, unknown)",
    "AsyncStorage.setItem(key, text)",
  ]) {
    expect(() => storageNames(write, "unknown.ts")).toThrow();
  }
});

// Review every new file or secure key for sign-out, including interrupted writes.
test("accounts for app-owned storage roots and secure keys", () => {
  const src = join(import.meta.dir, "..");
  const names = new Set<string>();
  for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync(src)) {
    if (file.includes(".test.")) continue;
    const source = readFileSync(join(src, file), "utf8");
    for (const name of storageNames(source, file)) names.add(name);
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
