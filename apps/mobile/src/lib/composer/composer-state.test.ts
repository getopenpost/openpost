import { expect, test } from "bun:test";
import type { ComposerDraft } from "./use-composer-draft";
import {
  firstWrittenAccount,
  primaryAction,
  savesItself,
  saveState,
  tightestRooms,
} from "./composer-state";

const post = { id: "post", status: "draft", segments: null, renditions: null };
function draft(snapshot: object, changes: object = {}) {
  return {
    snapshot: { ...post, ...snapshot },
    body: "Words",
    attachments: [],
    unsaved: true,
    annotatedRenditionEdits: {},
    ...changes,
  } as unknown as ComposerDraft;
}

test("only drafts nobody is reviewing save themselves", () => {
  expect(savesItself(draft({}))).toBe(true);
  expect(savesItself(draft({}, { unsaved: false }))).toBe(false);
  expect(savesItself(draft({ status: "scheduled" }))).toBe(false);
  expect(savesItself(draft({ review_state: "pending" }))).toBe(false);
});

test("a new post is created once there are words or a picture, not before", () => {
  const empty = { body: "  ", attachments: [] };
  expect(savesItself(draft({ id: "" }, empty))).toBe(false);
  expect(savesItself(draft({ id: "" }))).toBe(true);
  expect(savesItself(draft({ id: "" }, { ...empty, attachments: [{ localId: "a" }] }))).toBe(true);
  // Emptying a stored draft is an edit like any other.
  expect(savesItself(draft({}, empty))).toBe(true);
});

test("the save state never claims more than the server has", () => {
  const calm = { online: true, saving: false, stored: true, unsaved: false };
  expect(saveState(calm)).toBe("Saved");
  expect(saveState({ ...calm, unsaved: true })).toBe("Unsaved changes");
  expect(saveState({ ...calm, saving: true, unsaved: true })).toBe("Saving");
  expect(saveState({ ...calm, online: false, unsaved: true })).toBe("Offline");
  expect(saveState({ ...calm, stored: false })).toBe("");
});

test("the button says what happens, or what is missing first", () => {
  const plain = { hasAccounts: true, now: false, past: false, status: "draft", timed: false };
  const label = (changes: Partial<typeof plain>) => primaryAction({ ...plain, ...changes })?.label;
  expect(label({})).toBe("Save draft");
  expect(label({ timed: true })).toBe("Schedule");
  expect(label({ timed: true, past: true })).toBe("Choose a later time");
  expect(label({ now: true })).toBe("Publish now");
  expect(label({ now: true, hasAccounts: false })).toBe("Choose accounts");
  expect(label({ status: "scheduled", timed: true })).toBe("Save changes");
  expect(label({ status: "published" })).toBeUndefined();
});

test("the networks with the least room come first, once each", () => {
  const account = (id: string, platform: string, limit: number, ...texts: string[]) => ({
    id,
    platform,
    texts,
    capability: { text_limit: limit } as never,
  });
  const rooms = tightestRooms([
    account("li", "linkedin", 3000, "a".repeat(10)),
    account("bs", "bluesky", 300, "a".repeat(10), "a".repeat(310)),
    account("x1", "x", 280, "a".repeat(10)),
    account("x2", "x", 280, "a".repeat(30)),
  ]);
  expect(rooms).toEqual([
    { accountId: "bs", left: -10, platform: "bluesky" },
    { accountId: "x2", left: 250, platform: "x" },
  ]);
});

test("a post that only accounts have words or pictures for opens on the first of them", () => {
  const source = (body: string, media: object[] = []) => ({ body, media });
  const rendition = (id: string, segment: object) => ({
    social_account_id: id,
    segments: [segment],
  });
  const first = (post: object) => firstWrittenAccount(post as never);
  const pictures = [
    rendition("empty", source("")),
    rendition("drawn", source("", [{ id: "meme" }])),
  ];
  expect(first({ segments: [source("  ")], renditions: pictures })).toBe("drawn");
  expect(
    first({ segments: [source("")], renditions: [rendition("own", { body_override: "Hi" })] }),
  ).toBe("own");
  expect(first({ segments: [source("Shared")], renditions: pictures })).toBeNull();
  expect(first({ segments: [source("", [{ id: "photo" }])], renditions: pictures })).toBeNull();
  expect(first({ segments: null, renditions: null })).toBeNull();
});
