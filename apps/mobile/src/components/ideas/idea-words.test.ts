import { expect, test } from "bun:test";
import type { ScratchpadItem } from "@openpost/query-catalog";
import {
  ideaChanged,
  ideaCopy,
  ideaIsEmpty,
  ideaIsLinked,
  newestFirst,
  postWords,
} from "./idea-words";

function idea(patch: Partial<ScratchpadItem>): ScratchpadItem {
  return {
    id: "a",
    workspace_id: "w",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    revision: 2,
    text: "",
    draft_text: "",
    source_url: "",
    source_author: "",
    source_excerpt: "",
    planned_date: "",
    media_ids: [],
    reference_ids: [],
    voice_profile_id: "",
    ...patch,
  };
}

test("a post is made from the person's words, never the source they saved", () => {
  expect(postWords(idea({ text: "My take", source_excerpt: "Their quote" }))).toBe("My take");
  expect(postWords(idea({ text: "My take", draft_text: "The post" }))).toBe("The post");
  expect(postWords(idea({ text: " ", source_excerpt: "Their quote" }))).toBe("");
});

test("a newer revision alone is not an unsaved change", () => {
  const saved = { workspace_id: "w", text: "One", expected_revision: 1, media_ids: ["m"] };
  expect(ideaChanged({ ...saved, expected_revision: 2, media_ids: ["m"] }, saved)).toBe(false);
  expect(ideaChanged({ ...saved, text: "Two" }, saved)).toBe(true);
});

test("a source or a file is worth saving without a note", () => {
  expect(ideaIsEmpty({ workspace_id: "w", text: "  ", source_author: "Jo" })).toBe(true);
  expect(ideaIsEmpty({ workspace_id: "w", source_url: "https://example.org" })).toBe(false);
  expect(ideaIsEmpty({ workspace_id: "w", media_ids: ["m"] })).toBe(false);
});

test("an idea with a post or a reference to it asks before it goes", () => {
  const plain = idea({ id: "plain" });
  expect(ideaIsLinked(plain, [plain])).toBe(false);
  expect(ideaIsLinked(plain, [plain, idea({ id: "b", reference_ids: ["plain"] })])).toBe(true);
  expect(ideaIsLinked(idea({ publication_id: "p" }), [])).toBe(true);
});

test("undo writes the idea again without the revision of the deleted one", () => {
  expect(ideaCopy({ workspace_id: "w", text: "Back", expected_revision: 4 })).toEqual({
    workspace_id: "w",
    text: "Back",
  });
});

test("ideas stay in the order they were written", () => {
  const older = idea({ id: "older", updated_at: "2026-12-09T10:00:00Z" });
  const newer = idea({ id: "newer", created_at: "2026-12-02T10:00:00Z" });
  expect(newestFirst([older, newer]).map(({ id }) => id)).toEqual(["newer", "older"]);
});
