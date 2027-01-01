import { expect, test } from "bun:test";

import { aiIsMissing } from "./ai-words";

test("only a server without AI reads as not set up", () => {
  expect(aiIsMissing("AI direction planning is not configured")).toBe(true);
  expect(aiIsMissing("Could not generate posts (500)")).toBe(false);
  expect(aiIsMissing("The model is busy. Try again.")).toBe(false);
});
