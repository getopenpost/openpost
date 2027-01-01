import { describe, expect, test } from "bun:test";
import type { Today } from "@openpost/query-catalog";

import { needsYou, postsAhead, timeUntil, weekDots } from "./today-view";

const now = Date.parse("2027-01-01T09:41:00Z");
const post = (id: string, fields: object) => ({
  id,
  source_text: id,
  updated_at: "2027-01-01T08:00:00Z",
  renditions: [],
  ...fields,
});
const at = (time: string) => ({ status: "scheduled", scheduled_at: `2027-01-01T${time}:00Z` });
const day = (date: string, posts: object[]) => ({ date, posts, free_times: [] });
function today(fields: object): Today {
  // SAFETY: the helpers read only the fields these fixtures set.
  return {
    timezone: "UTC",
    days: [day("2027-01-01", []), day("2027-01-02", [])],
    failed: { posts: [], total: 0 },
    week: { sent: { value: 4, daily: [3, 1, 1, 0, 1, 1, 0] } },
    ...fields,
  } as unknown as Today;
}

describe("today", () => {
  test("the week counts what went out and only the plans the answer knows", () => {
    const week = weekDots(
      today({
        days: [
          day("2027-01-01", [post("a", at("18:00"))]),
          day("2027-01-02", [post("b", at("18:00")), post("draft", { status: "draft" })]),
        ],
      }),
    );
    expect(week.sent).toBe(4);
    expect(week.total).toBe(6);
    expect(week.dots.map(({ state }) => state)).toEqual([
      "sent",
      "sent",
      "empty",
      "sent",
      "sent",
      "today",
      "planned",
    ]);
    expect(week.dots[0].date).toBe("2026-12-27");
  });

  test("a post that waits for approval is not announced as the next one", () => {
    const answer = today({
      days: [
        day("2027-01-01", [
          post("waits", { ...at("12:00"), review_state: "pending" }),
          post("late", at("19:00")),
          post("next", at("18:00")),
        ]),
      ],
    });
    expect(postsAhead(answer).map(({ id }) => id)).toEqual(["next", "late"]);
    expect(needsYou(answer, true, now).shown.map(({ key }) => key)).toEqual(["blocked:waits"]);
    expect(needsYou(answer, false, now).shown).toEqual([]);
  });

  test("the countdown rounds up and never runs below zero", () => {
    expect(timeUntil("2027-01-01T18:00:00Z", now)).toBe("in 8 h 19 min");
    expect(timeUntil("2027-01-01T09:41:20Z", now)).toBe("in 1 min");
    expect(timeUntil("2027-01-01T11:41:00Z", now)).toBe("in 2 h");
    expect(timeUntil("2027-01-01T09:40:00Z", now)).toBe("Due now");
  });

  test("a failure names its networks, its cause and what can be done", () => {
    const failed = (id: string, rendition: object) =>
      post(id, { status: "failed", renditions: [{ status: "failed", ...rendition }] });
    const posts = [
      failed("lost", { platform: "linkedin", error_action: "reconnect", social_account_id: "acc" }),
      failed("unclear", { platform: "x", delivery: { state: "ambiguous" } }),
      failed("retrying", {
        platform: "x",
        error_retryable: true,
        error_retry_at: "2027-01-01T10:00:00Z",
      }),
      failed("refused", { platform: "bluesky", error_message: "Too long. Shorten it." }),
    ];
    const { shown } = needsYou(today({ failed: { posts, total: 4 } }), true, now);
    expect(
      shown.map((need) => need.kind === "failed" && [need.title, need.detail, need.reconnect]),
    ).toEqual([
      ["LinkedIn didn’t get “lost”", "The account lost access", "acc"],
      ["Check X for “unclear”", "The network did not confirm it", undefined],
      ["Bluesky didn’t get “refused”", "Too long.", undefined],
    ]);
  });

  test("people come before old failures, and what does not fit has a way to it", () => {
    const old = post("old", { status: "failed", updated_at: "2026-12-20T08:00:00Z" });
    const items = Array.from({ length: 5 }, (_, index) => ({ id: `p${index}` }));
    const answer = today({ failed: { posts: [old], total: 1 }, waiting: { items, total: 5 } });
    expect(needsYou(answer, true, now).shown.every(({ kind }) => kind === "reply")).toBe(true);
    expect(needsYou(answer, true, now).more).toBe("posts");
    const many = today({ waiting: { items, total: 9 } });
    expect(needsYou(many, true, now).more).toBe("inbox");
  });
});
