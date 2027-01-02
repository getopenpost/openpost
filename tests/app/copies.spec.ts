import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { e2ePort, execute } from "./database";
import {
  authenticatePage,
  clickComposerDeliveryAction,
  createWorkspace,
  registerUser,
} from "./helpers";

// The stand-in Mastodon of scripts/e2e-external-boundaries.ts. What it shows the
// public is read through Mastodon's own API.
const mastodon = `https://127.0.0.1:${e2ePort + 14}`;
const controls = `http://127.0.0.1:${e2ePort + 12}`;
const picture = readFileSync(new URL("../../assets/brand/apple-touch-icon.png", import.meta.url));

test.use({ ignoreHTTPSErrors: true });
// Two accounts are connected and several jobs run, on machines that are busy.
test.setTimeout(60_000);

type Status = {
  id: string;
  url: string;
  content: string;
  in_reply_to_id: string | null;
  media_attachments: Array<{ url: string; description: string | null }>;
};

/** Signs in on the network, approves OpenPost there and comes back. */
async function connectMastodon(page: Page, username: string) {
  await page.goto("/accounts");
  await page
    .getByTestId("provider-card-mastodon")
    .getByRole("button", { name: "Connect Mastodon", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Server address").fill(mastodon);
  await dialog.locator('button[type="submit"]').click();
  await page.getByLabel("Username").fill(username);
  await page.getByRole("button", { name: "Authorize" }).click();
  await expect(page).toHaveURL(/\/accounts\/mastodon\/callback\?code=/);
  await page.getByRole("button", { name: "Connect an account" }).click();
  await expect(page).not.toHaveURL(/\/accounts\/mastodon\/callback/);
}

async function writeByHand(acct: string, status: string, more: Record<string, unknown> = {}) {
  const response = await fetch(`${controls}/__e2e/mastodon/statuses`, {
    method: "POST",
    body: JSON.stringify({ acct, status, minutes_ago: 5, ...more }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Status;
}

/** Everything an account shows the public, oldest first. */
async function timeline(page: Page, acct: string): Promise<Status[]> {
  const account = await page.request.get(`${mastodon}/api/v1/accounts/lookup`, {
    params: { acct },
  });
  const { id } = await account.json();
  const statuses = await page.request.get(`${mastodon}/api/v1/accounts/${id}/statuses`);
  return ((await statuses.json()) as Status[]).reverse();
}

const words = (statuses: Status[]) => statuses.map(({ content }) => content);

/** A new workspace with two accounts, connected the way people do it. */
async function connectTwoAccounts(page: Page, request: APIRequestContext) {
  const suffix = randomUUID().slice(0, 8);
  const [ana, studio] = [`ana_${suffix}`, `studio_${suffix}`];
  const user = await registerUser(request, `copies-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, user.token, "Ana Studio");
  await authenticatePage(page, user.token);
  await connectMastodon(page, ana);
  await connectMastodon(page, studio);
  await page.goto("/workflows/copies");
  await page.getByRole("button", { name: "Choose accounts" }).click();
  return { workspaceID: workspace.id as string, suffix, ana, studio };
}

async function createRule(page: Page, from: string, to: string, askFirst = false) {
  const panel = page.getByRole("dialog", { name: "Copy new posts" });
  await panel.getByLabel("From", { exact: true }).click();
  await page.getByRole("option", { name: new RegExp(from) }).click();
  await panel.getByRole("checkbox", { name: new RegExp(to) }).click();
  if (askFirst) {
    await panel.getByText("More options").click();
    await panel.getByRole("button", { name: "Ask me first" }).click();
  }
  await panel.getByRole("button", { name: "Start copying" }).click();
  await expect(panel).toBeHidden();
}

/** The rules of a workspace have been on for an hour. */
function startEarlier(workspaceID: string) {
  execute(`
    UPDATE crosspost_rules SET enabled_at = now() - interval '1 hour' WHERE workspace_id = '${workspaceID}';
    UPDATE crosspost_sources SET since = now() - interval '1 hour' WHERE workspace_id = '${workspaceID}';
  `);
}

/** The minute between two runs of the jobs, and between two looks at a post, has passed. */
function passAMinute(workspaceID: string) {
  execute(`
    UPDATE crosspost_items SET due_at = now() WHERE workspace_id = '${workspaceID}' AND due_at > now();
    UPDATE jobs SET run_at = now() WHERE type IN ('crosspost_sweep', 'crosspost_copy') AND status = 'pending' AND run_at > now();
  `);
}

/** Reads every watched account of the workspace once more. */
async function lookAgain(workspaceID: string) {
  const asked = execute("SELECT clock_timestamp()");
  execute(
    `UPDATE crosspost_sources SET next_check_at = now() WHERE workspace_id = '${workspaceID}'`,
  );
  await expect
    .poll(() => {
      passAMinute(workspaceID);
      return execute(
        `SELECT bool_and(last_checked_at > '${asked}') FROM crosspost_sources WHERE workspace_id = '${workspaceID}'`,
      );
    })
    .toBe("t");
}

test("a thread written on Mastodon is copied once, with its picture, and copies stay where they are", async ({
  page,
  request,
}) => {
  const { workspaceID, suffix, ana, studio } = await connectTwoAccounts(page, request);
  await createRule(page, ana, studio);
  await expect(
    page.getByText(new RegExp(`New posts on .?@${ana} .* go to .?@${studio} `)),
  ).toBeVisible();
  startEarlier(workspaceID);

  const opening = `We opened the new studio today, ${suffix}.\nCome & see "the big table".`;
  const first = await writeByHand(ana, opening, {
    minutes_ago: 6,
    media: {
      base64: picture.toString("base64"),
      type: "image/png",
      description: "A bright room with a long wooden table",
    },
  });
  const address = `https://studio.example/visit/${suffix}?day=saturday&hour=six`;
  await writeByHand(ana, `How to find us: ${address} #opening`, { in_reply_to_id: first.id });
  await writeByHand(ana, `Only for people here, ${suffix} #nocopy`);

  await page.getByRole("button", { name: /^Actions for/ }).click();
  await page.getByRole("menuitem", { name: "Check now" }).click();
  await expect
    .poll(
      async () => {
        passAMinute(workspaceID);
        return words(await timeline(page, studio));
      },
      { timeout: 20_000 },
    )
    .toEqual([
      `<p>We opened the new studio today, ${suffix}.<br />Come &amp; see &quot;the big table&quot;.</p>`,
      // The network shortens the address it shows. The link is whole.
      expect.stringContaining(`<a href="${address.replace("&", "&amp;")}"`),
    ]);

  const [copy, reply] = await timeline(page, studio);
  expect(reply.content).toBe((await timeline(page, ana))[1].content);
  expect(copy.in_reply_to_id).toBeNull();
  expect(reply.in_reply_to_id).toBe(copy.id);
  expect(reply.media_attachments).toEqual([]);
  expect(copy.media_attachments).toHaveLength(1);
  expect(copy.media_attachments[0].description).toBe("A bright room with a long wooden table");
  const received = await page.request.get(copy.media_attachments[0].url);
  expect((await received.body()).equals(picture)).toBe(true);

  const posts = page.getByRole("region", { name: "Recent posts" }).getByRole("listitem");
  const thread = posts.filter({ hasText: "We opened the new studio" }).first();
  await expect(thread.getByRole("link", { name: "Copied" })).toHaveAttribute("href", copy.url, {
    timeout: 15_000,
  });
  await expect(thread).toContainText("Thread of 2 posts");
  await expect(posts.filter({ hasText: "Only for people here" }).first()).toContainText("#nocopy");

  // The other way round: only what a person writes on the second account comes back.
  const answer = `A note from the studio itself, ${suffix}.`;
  await writeByHand(studio, answer);
  await page.getByRole("button", { name: "Copy another account" }).click();
  await createRule(page, studio, ana);
  startEarlier(workspaceID);
  await lookAgain(workspaceID);
  await expect
    .poll(
      async () => {
        passAMinute(workspaceID);
        return words(await timeline(page, ana)).filter((text) => text.includes("itself"));
      },
      { timeout: 20_000 },
    )
    .toEqual([`<p>${answer}</p>`]);
  await page.reload();
  await expect(page.getByRole("link", { name: "Copied" })).toHaveCount(2);

  // Both accounts now hold a copy. Another look at them finds nothing new.
  await lookAgain(workspaceID);
  await lookAgain(workspaceID);
  expect(
    execute(`SELECT count(*) FROM crosspost_items WHERE workspace_id = '${workspaceID}'`),
  ).toBe("3");
  expect(await timeline(page, ana)).toHaveLength(4);
  expect(await timeline(page, studio)).toHaveLength(3);
});

test("a rule that asks first leaves a draft that its person publishes", async ({
  page,
  request,
}) => {
  const { workspaceID, suffix, ana, studio } = await connectTwoAccounts(page, request);
  await createRule(page, ana, studio, true);
  startEarlier(workspaceID);
  const text = `Two seats are left for the workshop, ${suffix}.`;
  await writeByHand(ana, text);
  await lookAgain(workspaceID);
  await expect
    .poll(() => {
      passAMinute(workspaceID);
      return execute(`SELECT state FROM crosspost_items WHERE workspace_id = '${workspaceID}'`);
    })
    .toBe("done");
  expect(await timeline(page, studio)).toEqual([]);

  await page.reload();
  await page.getByRole("link", { name: "Needs your decision" }).click();
  await expect(page.getByText("Copied from your Mastodon post")).toBeVisible();
  await clickComposerDeliveryAction(page, "Publish now");
  await expect.poll(async () => words(await timeline(page, studio))).toEqual([`<p>${text}</p>`]);

  await page.goto("/workflows/copies");
  const [copy] = await timeline(page, studio);
  await expect(page.getByRole("link", { name: "Copied" })).toHaveAttribute("href", copy.url);
});
