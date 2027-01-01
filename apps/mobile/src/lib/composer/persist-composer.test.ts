import { expect, mock, test } from "bun:test";
import type { paths } from "@openpost/api-contract";
import createClient from "openapi-fetch";
import { publicationDestinations, type KnownDestination } from "../destination-selection";
import { captureWorkspaceQueryScope } from "../query-session";
import type { DraftCreation } from "./persist-composer";
import type { ComposerDraft } from "./use-composer-draft";

mock.module("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
const { composerPersistence } = await import("./persist-composer");

function editor(capabilities: { account_id: string; output_profile: string }[] = []) {
  const snapshot = {
    id: "post",
    revision: 3,
    source_text: "Saved",
    renditions: [
      { social_account_id: "old", platform: "x" },
      { social_account_id: "inbox", platform: "whatsapp" },
    ],
  } as ComposerDraft["snapshot"];
  const draft: Partial<ComposerDraft> = {
    snapshot,
    body: "Unsaved edits",
    attachments: [],
    canonicalTextEdits: {},
    scheduledAt: null,
    renditionTextEdits: {},
    annotatedRenditionEdits: {},
    trackedLinks: {},
    markEditorDirty() {},
    acceptSnapshot() {},
  };
  const creation: { current: DraftCreation | null } = { current: null };
  const headers: (string | null)[] = [];
  const requests: string[] = [];
  const writes: unknown[] = [];
  const api = createClient<paths>({
    baseUrl: "https://mobile.example.com",
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      headers.push(request.headers.get("Idempotency-Key"));
      if (request.body) writes.push(await request.json());
      if (path === "/capabilities/resolve") return Response.json({ accounts: capabilities });
      return Response.json({
        ...snapshot,
        id: snapshot.id || "created",
        revision: snapshot.revision + requests.length,
      });
    },
  });
  const resolveAttachments = mock<Parameters<typeof composerPersistence>[0]["resolveAttachments"]>(
    async () => [],
  );
  function save(accounts: KnownDestination[] | undefined, selected: string[], setId = "") {
    const persist = composerPersistence({
      draft: draft as ComposerDraft,
      destinations: publicationDestinations(accounts, [], selected, setId, snapshot.renditions),
      resolveAttachments,
      creation,
      readiness: {
        computeReadinessInput: (_, accountIds = []) => ({
          accountIds,
          segments: [],
          accountSegments: {},
        }),
        selectedImageIDs: () => ({}),
      },
    });
    return persist(
      {
        ...captureWorkspaceQueryScope("workspace"),
        publicationId: snapshot.id,
        originalActivity: "draft",
        originalCalendarEntry: false,
      },
      api,
    );
  }
  return { draft, headers, snapshot, requests, writes, resolveAttachments, save };
}

test("a saved messaging-only account stays in the draft without being updated or deleted", async () => {
  const { requests, save } = editor();
  const accounts = [
    { id: "old", platform: "x", messaging_only: true },
    { id: "inbox", platform: "whatsapp" },
  ];
  await save(accounts, ["old", "inbox"]);
  expect(requests).toEqual(["PUT /publications/post"]);
});

test("adding a Snapchat image Story keeps the internal name off the first segment", async () => {
  const { draft, snapshot, writes, resolveAttachments, save } = editor([
    { account_id: "snap", output_profile: "snapchat.story" },
  ]);
  snapshot.title = "Launch day";
  draft.body = "";
  resolveAttachments.mockResolvedValue([
    { localId: "local", mediaId: "portrait", mimeType: "image/jpeg" },
  ]);
  await save([{ id: "snap", platform: "snapchat" }], ["snap"]);
  expect(writes[1]).toMatchObject({
    segments: [{ body: "", title: "", media: [{ media_id: "portrait" }] }],
  });
  expect(writes[1]).not.toHaveProperty("title");
  expect(writes[2]).toEqual({ expected_revision: 5, renditions: [{ social_account_id: "snap" }] });
});

test("saved Snapchat Stories preserve explicit segment titles for validation", async () => {
  const { snapshot, writes, save } = editor();
  snapshot.title = "Internal name";
  snapshot.segments = [
    {
      id: "first",
      position: 0,
      body: "",
      title: "Authored title",
      description: "",
      settings: {},
      media: [],
    },
  ];
  Object.assign(snapshot.renditions![0], {
    platform: "snapchat",
    output_profile: "snapchat.story",
  });
  const accounts = [{ id: "old", platform: "snapchat" }];
  await save(accounts, ["old"]);
  expect(writes[0]).toMatchObject({ segments: [{ title: "Authored title" }] });
});

test("a replacement set waits for accounts before any save and can retry with the edits", async () => {
  const { requests, writes, resolveAttachments, save } = editor();
  await expect(save(undefined, ["new"], "replacement")).rejects.toThrow(/destinations/i);
  expect(resolveAttachments).not.toHaveBeenCalled();
  expect(requests).toEqual([]);

  await save([{ id: "new", platform: "mastodon" }], ["new"], "replacement");
  expect(requests).toEqual([
    "POST /capabilities/resolve",
    "PUT /publications/post",
    "PUT /publications/post/renditions",
    "DELETE /publications/post/renditions/old",
    "DELETE /publications/post/renditions/inbox",
  ]);
  expect(writes[1]).toMatchObject({ source_text: "Unsaved edits", social_set_id: "replacement" });
  expect(writes[2]).toMatchObject({ renditions: [{ social_account_id: "new" }] });
});

test("a draft save retains saved WhatsApp without upserting it until explicitly removed", async () => {
  const { requests, writes, save } = editor();
  const accounts = [
    { id: "old", platform: "x" },
    { id: "inbox", platform: "whatsapp" },
  ];
  await save(accounts, ["old", "inbox"]);
  expect(requests).toEqual(["PUT /publications/post", "PUT /publications/post/renditions"]);
  expect(writes[1]).toMatchObject({ renditions: [{ social_account_id: "old" }] });
  await save(accounts, []);
  expect(requests.slice(2)).toEqual([
    "PUT /publications/post",
    "DELETE /publications/post/renditions/old",
    "DELETE /publications/post/renditions/inbox",
  ]);
});

test("a save writes tracked links for selected accounts and leaves the authored URL alone", async () => {
  const { draft, writes, save } = editor();
  const body = "Read https://acme.com/launch";
  const link = {
    link_id: "link",
    url: "https://acme.com/launch",
    short_url: "https://go.acme.com/a",
    start: 5,
    end: 28,
  };
  draft.body = body;
  draft.trackedLinks = {
    first: ["old", "removed"].map((account_id) => ({ ...link, account_id, body })),
  };
  await save([{ id: "old", platform: "x" }], ["old"]);
  expect(writes[0]).toMatchObject({
    source_text: body,
    segments: [{ body, settings: { tracked_links: [{ ...link, account_id: "old" }] } }],
  });
});

test("the first save creates the post, and asking again repeats the same request", async () => {
  const { draft, headers, snapshot, requests, writes, save } = editor();
  Object.assign(snapshot, { id: "", revision: 0, renditions: null });
  draft.body = "First words";
  await save([], []);
  expect(requests).toEqual(["POST /publications", "PUT /publications/created"]);
  expect(writes[0]).toMatchObject({ workspace_id: "workspace", source_text: "First words" });
  expect(writes[1]).toMatchObject({ expected_revision: 1, source_text: "First words" });

  // The answer never reached the editor, which has more words by now.
  draft.body = "First words and more";
  await save([], []);
  expect(headers[0]).toBeTruthy();
  expect(headers[2]).toBe(headers[0]!);
  expect(writes[2]).toEqual(writes[0]);
  expect(writes[3]).toMatchObject({ source_text: "First words and more" });
});
