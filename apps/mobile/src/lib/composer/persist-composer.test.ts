import { expect, mock, test } from "bun:test";
import type { paths } from "@openpost/api-contract";
import createClient from "openapi-fetch";
import { publicationDestinations, type KnownDestination } from "../destination-selection";
import { captureWorkspaceQueryScope } from "../query-session";
import type { ComposerDraft } from "./use-composer-draft";

mock.module("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
const { composerPersistence } = await import("./persist-composer");

function editor() {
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
  const requests: string[] = [];
  const writes: unknown[] = [];
  const api = createClient<paths>({
    baseUrl: "https://mobile.example.com",
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (request.body) writes.push(await request.json());
      if (path === "/capabilities/resolve") return Response.json({ accounts: [] });
      return Response.json({ ...snapshot, revision: snapshot.revision + requests.length });
    },
  });
  const resolveAttachments = mock(async () => []);
  function save(accounts: KnownDestination[] | undefined, selected: string[], setId = "") {
    const persist = composerPersistence({
      draft: draft as ComposerDraft,
      destinations: publicationDestinations(accounts, [], selected, setId, snapshot.renditions),
      resolveAttachments,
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
  return { draft, requests, writes, resolveAttachments, save };
}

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
