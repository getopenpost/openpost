import { expect, test } from "bun:test";
import type { Publication } from "@/lib/query-cache";
import { carryEdits } from "./carry-edits";

type Post = Parameters<typeof carryEdits>[0];
const blank = { segments: null, renditions: null } as Post;
const stored = {
  segments: [{ id: "part-1" }],
  renditions: [
    {
      social_account_id: "x",
      segments: [{ position: 0, publication_segment_id: "part-1" }],
    },
  ],
} as Publication as Post;
const words = { body: "Typed while it saved" };
const edits: Parameters<typeof carryEdits>[2] = {
  canonicalTextEdits: { first: words },
  trackedLinks: {},
  renditionTextEdits: { x: { body: "For X" } },
  annotatedRenditionEdits: { x: { body: { body: "For X" } } },
};

test("words typed during the first save follow their part to its new name", () => {
  const carried = carryEdits(blank, stored, edits);
  expect(carried.canonicalTextEdits).toEqual({ "part-1": words });
  expect(carried.renditionTextEdits).toEqual({ x: { "segment:0": "For X" } });
  expect(carried.annotatedRenditionEdits).toEqual({ x: { "segment:0": { body: "For X" } } });
});

test("a later save leaves every name alone", () => {
  const named = carryEdits(blank, stored, edits);
  expect(carryEdits(stored, stored, named)).toEqual(named);
});
