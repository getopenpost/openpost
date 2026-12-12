import { expect, test } from "bun:test";
import { markQueryActorChanged } from "./query-session";
import {
  scratchpadInput,
  sendScratchpadEntry,
  sharedSource,
  takeScratchpadEntry,
} from "./scratchpad";

test("shared posts keep the quote and URL out of the author's text", () => {
  const url = "https://example.com/post/3";
  const source = sharedSource("A quote.\n" + url, url);
  expect(source).toEqual({ source_excerpt: "A quote.", source_url: url });
  expect(sharedSource(url, "")).toEqual({ source_excerpt: "", source_url: url });
  expect(sharedSource("Just a quote", "")).toEqual({
    source_excerpt: "Just a quote",
    source_url: "",
  });
  const input = { ...scratchpadInput("a"), ...source };
  expect(input.text).toBe("");
  expect(input.draft_text).toBe("");
});

test("one-time handoffs cannot cross Workspaces or an actor change", () => {
  const idea = { idea: "my private note" };
  const first = sendScratchpadEntry("a", idea);
  expect(takeScratchpadEntry("a", first)).toEqual(idea);
  expect(takeScratchpadEntry("a", first)).toBeUndefined();
  expect(takeScratchpadEntry("b", sendScratchpadEntry("a", idea))).toBeUndefined();
  const last = sendScratchpadEntry("a", idea);
  markQueryActorChanged();
  expect(takeScratchpadEntry("a", last)).toBeUndefined();
});

test("planning replaces only the chosen day and preserves the opened revision", () => {
  const item = {
    id: "1",
    workspace_id: "a",
    created_at: "",
    updated_at: "",
    revision: 4,
    publication_id: "post",
    text: "A note",
    draft_text: "Post text",
    source_url: "https://example.org",
    source_author: "Jo",
    source_excerpt: "A quote",
    planned_date: "2026-12-01",
    media_ids: ["m"],
    reference_ids: ["r"],
    voice_profile_id: "v",
  };
  const input = { ...scratchpadInput("a", item), planned_date: "" };
  expect(input).toEqual({
    workspace_id: "a",
    expected_revision: 4,
    text: "A note",
    draft_text: "Post text",
    source_url: "https://example.org",
    source_author: "Jo",
    source_excerpt: "A quote",
    planned_date: "",
    media_ids: ["m"],
    reference_ids: ["r"],
    voice_profile_id: "v",
  });
  expect(() => scratchpadInput("b", item)).toThrow();
});
