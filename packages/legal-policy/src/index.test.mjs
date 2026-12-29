import assert from "node:assert/strict";
import test from "node:test";
import { formatLegalDate, formatPolicyEffectiveDate } from "./index.js";

test("rejects impossible effective dates instead of displaying the next month", () => {
  assert.equal(formatLegalDate("2024-02-29"), "29 February 2024");
  assert.throws(
    () => formatPolicyEffectiveDate({ effective_date: "2025-02-29" }),
    /invalid legal date/,
  );
});
