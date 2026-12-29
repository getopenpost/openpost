import { expect, it, vi } from "vitest";
import { draftTransferMessageSchema, draftTransferSchema, draftTransferLimits } from "./index";

const draft = { version: 1, parts: ["hello"], files: [] };

it("rejects malformed attachments even without the browser File constructor", () => {
  vi.stubGlobal("File", undefined);
  try {
    expect(
      draftTransferSchema.safeParse({ ...draft, files: [{ file: {}, alt: "" }] }).success,
    ).toBe(false);
    expect(draftTransferSchema.safeParse(draft).success).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("checks the message token and combined file and text quotas", () => {
  const message = { type: "openpost:tool-draft", token: crypto.randomUUID(), draft };
  expect(draftTransferMessageSchema.safeParse(message).success).toBe(true);
  expect(draftTransferMessageSchema.safeParse({ ...message, token: "invalid" }).success).toBe(
    false,
  );
  const part = "a".repeat(draftTransferLimits.partCharacters);
  const parts = Array(draftTransferLimits.totalCharacters / part.length).fill(part);
  expect(draftTransferSchema.safeParse({ ...draft, parts }).success).toBe(true);
  expect(draftTransferSchema.safeParse({ ...draft, parts: [...parts, "a"] }).success).toBe(false);
  const file = new File(["a"], "clip");
  Object.defineProperty(file, "size", { value: draftTransferLimits.fileBytes });
  const files = [{ file, alt: "" }];
  expect(draftTransferSchema.safeParse({ ...draft, files }).success).toBe(true);
  expect(draftTransferSchema.safeParse({ ...draft, files: [...files, ...files] }).success).toBe(
    false,
  );
});
