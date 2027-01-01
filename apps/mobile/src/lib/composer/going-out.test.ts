import { expect, test } from "bun:test";
import type { Publication } from "@/lib/query-cache";
import { goingOut } from "./going-out";

type Rendition = NonNullable<Publication["renditions"]>[number];

function post(status: string, ...renditions: Partial<Rendition>[]) {
  return {
    status,
    renditions: renditions.map((rendition, index) => ({
      id: `r${index}`,
      social_account_id: `a${index}`,
      platform: "x",
      ...rendition,
    })),
  } as Publication;
}

test("only a stored publication counts as live", () => {
  const result = goingOut(
    post(
      "publishing",
      { platform: "x", status: "published" },
      { platform: "linkedin", status: "publishing" },
      { platform: "bluesky", status: "scheduled" },
    ),
  );
  expect(result.rows.map((row) => row.state)).toEqual(["live", "sending", "waiting"]);
  expect(result).toMatchObject({ live: 1, settled: false, headline: "networks are live" });
});

test("a failure keeps its reason and its fix beside the networks that made it", () => {
  const result = goingOut(
    post(
      "failed",
      { platform: "x", status: "published" },
      {
        platform: "instagram",
        status: "failed",
        error_message: "Instagram signed you out",
        error_action: "reconnect",
      },
    ),
  );
  expect(result).toMatchObject({ live: 1, settled: true });
  expect(result.rows[1]).toMatchObject({
    state: "trouble",
    reason: "Instagram signed you out",
    fix: { kind: "reconnect" },
  });
});

test("a planned retry is still on its way", () => {
  const result = goingOut(
    post("failed", {
      status: "failed",
      error_retryable: true,
      error_retry_at: "2026-05-12T10:00:00Z",
    }),
  );
  expect(result.settled).toBe(false);
});

test("the count stops when everything is settled, and says so when nothing went out", () => {
  expect(goingOut(post("published", { status: "published" }))).toMatchObject({
    live: 1,
    settled: true,
    headline: "network is live",
  });
  expect(goingOut(post("failed", { status: "failed" }))).toMatchObject({
    live: 0,
    settled: true,
    headline: "Nothing went out",
  });
  expect(goingOut(post("publishing")).settled).toBe(false);
});
