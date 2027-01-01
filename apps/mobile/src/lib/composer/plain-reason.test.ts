import { expect, test } from "bun:test";
import { plainReason } from "./plain-reason";

test("a lost connection or upload never shows the phone's own technical words", () => {
  const lost = new Error(
    "fetch failed: UnexpectedException: Could not connect to the server. (at ExpoModulesCore/Promise.swift:56)",
  );
  expect(plainReason(lost)).toBe("Could not reach the server. Your words are still here.");
  const upload = new Error(
    "ERR_FILESYSTEM_CANNOT_UPLOAD: Unable to upload the file: 'Error Domain'",
  );
  expect(plainReason(upload)).toBe("Could not upload the media. Your words are still here.");
  expect(plainReason(new Error("This post changed elsewhere."))).toBe(
    "This post changed elsewhere.",
  );
});
