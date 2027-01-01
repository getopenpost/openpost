import { beforeEach, expect, mock, test } from "bun:test";

const files = new Map<string, string>();
const photos = new Set<string>();
let identity = { serverBaseUrl: "https://openpost.example", token: "token-1" };
mock.module("expo-file-system/legacy", () => ({
  documentDirectory: "file:///documents/",
  getInfoAsync: async (path: string) => ({
    exists:
      files.has(path) ||
      photos.has(path) ||
      (path.endsWith("/") && [...files.keys()].some((file) => file.startsWith(path))),
  }),
  makeDirectoryAsync: async () => undefined,
  readDirectoryAsync: async (path: string) =>
    [...files.keys()].map((file) => file.slice(path.length)),
  readAsStringAsync: async (path: string) => files.get(path) ?? "",
  writeAsStringAsync: async (path: string, content: string) => void files.set(path, content),
  deleteAsync: async (path: string) => {
    for (const file of files.keys()) if (file.startsWith(path)) files.delete(file);
  },
}));
mock.module("../api/client", () => ({
  captureApiRequestIdentity: () => identity,
  apiRequestIdentityIsCurrent: (captured: typeof identity) => captured === identity,
}));
const {
  forgetKeptEdits,
  keepEdits,
  keptEditsScope,
  postsWithKeptEdits,
  purgeKeptEdits,
  readKeptEdits,
} = await import("./kept-edits");

const edits = {
  revision: 3,
  body: "Half a sentence",
  scheduledAt: null,
  selectedSocialSetId: "",
  selectionTouched: true,
  selectedAccounts: ["account-1"],
  canonicalTextEdits: {},
  renditionTextEdits: {},
  annotatedRenditionEdits: {},
  trackedLinks: {},
  attachments: [],
};

beforeEach(() => {
  files.clear();
  photos.clear();
  identity = { serverBaseUrl: "https://openpost.example", token: "token-1" };
});

test("unsaved words come back for the same post, and its draft is marked", async () => {
  await keepEdits(keptEditsScope("post-1"), edits);

  expect(await readKeptEdits(keptEditsScope("post-1"))).toEqual(edits);
  expect(await readKeptEdits(keptEditsScope("post-2"))).toBeNull();
  expect(await postsWithKeptEdits(["post-1", "post-2"])).toEqual(new Set(["post-1"]));
});

test("saved or discarded edits do not come back", async () => {
  await keepEdits(keptEditsScope("post-1"), edits);
  await forgetKeptEdits(keptEditsScope("post-1"));

  expect(await readKeptEdits(keptEditsScope("post-1"))).toBeNull();
  expect(await postsWithKeptEdits(["post-1"])).toEqual(new Set());
});

test("another session neither reads the words nor receives a late write", async () => {
  const before = keptEditsScope("post-1");
  await keepEdits(before, edits);
  identity = { ...identity, token: "token-2" };

  expect(await readKeptEdits(keptEditsScope("post-1"))).toBeNull();
  await forgetKeptEdits(before);
  await keepEdits(before, edits);
  expect(files.size).toBe(0);
});

test("a write waiting at sign-out does not outlive the purge", async () => {
  const scope = keptEditsScope("post-1");
  await keepEdits(scope, edits);
  await purgeKeptEdits();
  await keepEdits(scope, edits);

  expect(files.size).toBe(0);
});

test("a cut-short file is ignored", async () => {
  const scope = keptEditsScope("post-1");
  await keepEdits(scope, edits);
  files.set(scope.file, files.get(scope.file)!.slice(0, 20));

  expect(await readKeptEdits(scope)).toBeNull();
});

test("uploads cut short start again, and photos the phone cleared are dropped", async () => {
  const photo = { uri: "file:///cache/a.jpg", mimeType: "image/jpeg", size: 1, altText: "" };
  photos.add(photo.uri);
  await keepEdits(keptEditsScope("post-1"), {
    ...edits,
    attachments: [
      { ...photo, localId: "a", filename: "a.jpg", status: "uploading" },
      { ...photo, localId: "b", filename: "b.jpg", status: "local", uri: "file:///cache/b.jpg" },
    ],
  });

  const kept = await readKeptEdits(keptEditsScope("post-1"));
  expect(kept?.attachments.map(({ localId, status }) => [localId, status])).toEqual([
    ["a", "local"],
  ]);
});
