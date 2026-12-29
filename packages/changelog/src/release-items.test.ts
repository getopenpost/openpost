import assert from "node:assert/strict";
import test from "node:test";
import { parseInline } from "./release-items";

test("does not turn a suffix of an unmatched code delimiter into a code span", () => {
  const marker = String.fromCharCode(96);
  const text = marker.repeat(2) + "unfinished" + marker;
  assert.deepEqual(parseInline(text), [{ type: "text", text }]);
  assert.deepEqual(parseInline(marker.repeat(2) + "a" + marker + "b" + marker.repeat(2)), [
    { type: "code", text: "a" + marker + "b" },
  ]);
});

test("keeps a long unmatched bracket run literal and reads the following link", () => {
  const prefix = "[".repeat(8000);
  assert.deepEqual(parseInline(prefix + "[docs](https://openpo.st/docs)"), [
    { type: "text", text: prefix },
    { type: "link", text: "docs", href: "https://openpo.st/docs" },
  ]);
});
