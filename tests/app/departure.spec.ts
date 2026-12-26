import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

type State = { status: string; delivery?: string; url?: string; error?: string };

function destination(id: string, platform: string, name: string, state: State) {
  return {
    id,
    publication_id: "departing-post",
    social_account_id: `account-${id}`,
    account: { platform, display_name: name, username: name },
    target_key: id,
    platform,
    profile: "short_text",
    output_profile: `${platform}.post`,
    format_locked: false,
    body: "The celadon cups are out of the kiln.",
    title: "",
    description: "",
    settings: {},
    media: [],
    segments: [],
    status: state.status,
    external_url: state.url,
    error_message: state.error,
    error_action: state.error ? "reconnect" : undefined,
    error_retryable: false,
    delivery: state.delivery && {
      state: state.delivery,
      external_url: state.url,
      recovery_action: "none",
      target_key: id,
      current_attempt_id: "attempt",
      current_attempt_number: 1,
      current_attempt_created_at: new Date().toISOString(),
    },
  };
}

test("a post goes live network by network and says which one needs help", async ({
  page,
  request,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { token } = await registerUser(request, `departure-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Departures");
  const url = "https://mastodon.example/@tejoclay/1";
  const waiting = { status: "scheduled" };
  const live = { status: "published", delivery: "live", url };
  const refused = {
    status: "failed",
    delivery: "rejected",
    error: "Reconnect this account, then publish again.",
  };
  let answer = {
    status: "publishing",
    first: { status: "publishing" } as State,
    second: waiting as State,
  };
  const scheduledAt = new Date().toISOString();
  await page.route(/\/api\/v1\/publications\/departing-post(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: "application/json",
      json: {
        id: "departing-post",
        workspace_id: workspace.id,
        revision: 1,
        title: "",
        content_profile: "short_text",
        source_text: "The celadon cups are out of the kiln.",
        status: answer.status,
        scheduled_at: scheduledAt,
        created_at: scheduledAt,
        updated_at: scheduledAt,
        media: [],
        segments: [],
        metadata: {},
        repost_override: { mode: "inherit" },
        renditions: [
          destination("one", "mastodon", "@tejoclay", answer.first),
          destination("two", "bluesky", "@studio.example", answer.second),
        ],
      },
    }),
  );
  await authenticatePage(page, token);
  await page.goto(`/publications/departing-post?workspace_id=${workspace.id}`);

  const view = page.getByTestId("departure-view");
  const lane = (name: string) => view.getByRole("listitem").filter({ hasText: name });
  await expect(page.getByRole("heading", { name: "Going out", exact: true })).toBeVisible();
  await expect(lane("@tejoclay")).toContainText("Posting");
  await expect(lane("@studio.example")).toContainText("Waiting");
  await expect(view.getByRole("link", { name: /^View on/ })).toHaveCount(0);

  answer = { status: "publishing", first: live, second: { status: "publishing" } };
  await expect(page.getByRole("heading", { name: "1 of 2 live", exact: true })).toBeVisible();
  await expect(lane("@tejoclay").getByRole("link")).toHaveAttribute("href", url);

  // Leaving keeps the count, and coming back shows the same view.
  await page.getByRole("link", { name: "Media", exact: true }).click();
  const chip = page.getByTestId("departure-chip");
  await expect(chip).toContainText("1 of 2 live");
  answer = { status: "failed", first: live, second: refused };
  await expect(chip).toContainText("1 not published");
  await chip.getByRole("link").click();

  // The post is settled by now, so its page takes over from the departure view.
  await expect(page.getByText("Reconnect this account, then publish again.")).toBeVisible();
  await expect(page.getByRole("link", { name: /^Reconnect account/ })).toHaveAttribute(
    "href",
    /account_id=account-two/,
  );

  // Its page still offers the next post, also to someone whose app starts on Today.
  answer = { status: "publishing", first: { status: "publishing" }, second: waiting };
  await page.evaluate(() => localStorage.setItem("openpost-landing", "today"));
  await page.goto(`/publications/departing-post?workspace_id=${workspace.id}`);
  await expect(page.getByRole("heading", { name: "Going out", exact: true })).toBeVisible();
  answer = { status: "published", first: live, second: { ...live, delivery: "live" } };
  await view.getByRole("link", { name: "New post", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Post text", exact: true })).toBeFocused();
});
