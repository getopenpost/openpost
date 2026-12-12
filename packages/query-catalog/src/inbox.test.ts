import { describe, expect, it } from "vitest";
import { isReplyWindowClosed } from "./inbox";

describe("message reply windows", () => {
  const expiry = "2026-10-20T12:00:00Z";
  const now = Date.parse(expiry);

  it("requires an expiry only for networks that require a reply window", () => {
    expect(isReplyWindowClosed(true, undefined, now)).toBe(true);
    expect(isReplyWindowClosed(false, undefined, now)).toBe(false);
    expect(isReplyWindowClosed(undefined, undefined, now)).toBe(false);
  });

  it.each([true, false, undefined])("closes at expiry with required=%s", (required) => {
    expect(isReplyWindowClosed(required, expiry, now - 1)).toBe(false);
    expect(isReplyWindowClosed(required, expiry, now)).toBe(true);
    expect(isReplyWindowClosed(required, expiry, now + 1)).toBe(true);
  });
});
