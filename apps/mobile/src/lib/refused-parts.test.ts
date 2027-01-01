import { expect, test } from "bun:test";
import { refusedPartMessages } from "./refused-parts";

test("a live post says what its network refused", () => {
  expect(
    refusedPartMessages({ platform: "youtube", refused_parts: ["thumbnail", "captions"] }),
  ).toEqual([
    "YouTube did not accept the thumbnail. Add it there.",
    "YouTube did not accept the captions. Add them there.",
  ]);
  expect(refusedPartMessages({ platform: "bluesky", refused_parts: ["reply_limit"] })).toEqual([
    "Bluesky did not accept the reply limit. Set it there.",
  ]);
  expect(refusedPartMessages({ platform: "youtube" })).toEqual([]);
});
