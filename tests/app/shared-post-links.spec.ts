import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";
import { execute } from "./database";

const sharedReason =
  "A shared link is used on more than one account or post, so its clicks are not credited to one account. They count toward this post's total only when no other post uses the link.";

type Link = { id: string; short_url: string };

async function createLinks(request: APIRequestContext, token: string, workspaceId: string) {
  const response = await request.post(`/api/v1/workspaces/${workspaceId}/links`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      request_id: randomUUID(),
      links: [
        { destination: "https://studio.example.com/launch", title: "Launch page" },
        { destination: "https://studio.example.com/pricing", title: "Pricing page" },
      ],
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).links as [Link, Link];
}

/** Publishes a post whose accounts each carried the link, as delivery would record it. */
function publish(publicationId: string, link: Link, accounts: string[]) {
  const text = `Launch day ${link.short_url}`;
  const mapping = JSON.stringify(
    accounts.map((account_id) => ({
      account_id,
      url: "https://studio.example.com",
      short_url: link.short_url,
      link_id: link.id,
      start: 11,
      end: text.length,
    })),
  );
  execute(`UPDATE publication_segments SET settings_json=jsonb_build_object('tracked_links','${mapping}'::jsonb) WHERE publication_id='${publicationId}';
 UPDATE renditions SET body='${text}',status='published' WHERE publication_id='${publicationId}';
 UPDATE publications SET status='published',actual_run_at=now()-interval '3 days' WHERE id='${publicationId}';`);
}

function clickTotal(page: Page) {
  return page.getByTestId("click-report").locator("span[aria-live=polite]");
}

test("a link shared by one post's accounts counts toward that post but not across posts", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `shared-links-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Shared links studio");
  const [alpha, beta] = [randomUUID(), randomUUID()];
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES
 ('${alpha}','${workspace.id}','alpha','bluesky','${alpha}','alpha.bsky.social','\\x00',true),
 ('${beta}','${workspace.id}','beta','bluesky','${beta}','beta.bsky.social','\\x00',true)`,
  );
  const [launch, pricing] = await createLinks(request, auth.token, workspace.id);
  const post = (title: string, accounts: string[]) =>
    createPublication(request, auth.token, workspace.id, "Launch day", {
      title,
      renditions: accounts.map((social_account_id) => ({ social_account_id })),
    });
  // One post on both accounts carries the launch link. Two other posts reuse the pricing link.
  const both = await post("Both accounts", [alpha, beta]);
  const first = await post("Pricing on alpha", [alpha]);
  const second = await post("Pricing on beta", [beta]);
  publish(both.id, launch, [alpha, beta]);
  publish(first.id, pricing, [alpha]);
  publish(second.id, pricing, [beta]);
  execute(`INSERT INTO tracked_link_rollups (link_id,day,published,dimension,label,clicks,partial,updated_at) VALUES
 ('${launch.id}',current_date,true,'total','',5,false,now()),
 ('${launch.id}',current_date-1,true,'total','',7,false,now()),
 ('${pricing.id}',current_date,true,'total','',9,false,now());`);
  await authenticatePage(page, auth.token);

  // The post on both accounts shows the launch link's 12 clicks as its total,
  // while each account keeps the shared badge instead of a click count.
  await page.goto(`/publications/${both.id}?workspace_id=${workspace.id}`);
  await expect(clickTotal(page)).toHaveText("12");
  const placements = page.locator(`a[href*="/analytics/links/${launch.id}?post="]`);
  await expect(placements).toHaveCount(2);
  for (const placement of await placements.all()) {
    await expect(placement).toContainText("Shared link");
    await expect(placement).not.toContainText("12");
  }
  await expect(page.getByText(sharedReason, { exact: true })).toBeVisible();

  // The link's own report counts the same clicks and leads back to the post.
  await placements.first().click();
  await expect(page).toHaveURL(new RegExp(`/analytics/links/${launch.id}\\?post=${both.id}`));
  await expect(clickTotal(page)).toHaveText("12");
  await page.getByRole("link", { name: "Post", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/publications/${both.id}`));
  await expect(clickTotal(page)).toHaveText("12");
  await expect(page.getByText(sharedReason, { exact: true })).toBeVisible();

  // A link reused by two posts cannot credit either one, so no total is shown.
  await page.goto(`/publications/${first.id}?workspace_id=${workspace.id}`);
  await expect(page.locator(`a[href*="/analytics/links/${pricing.id}?post="]`)).toContainText(
    "Shared link",
  );
  await expect(clickTotal(page)).toHaveText("-");
  await expect(page.getByText(sharedReason, { exact: true })).toBeVisible();

  // The pricing link's own report still has all 9 clicks and lists both posts.
  await page.goto(`/analytics/links/${pricing.id}?workspace=${workspace.id}`);
  await expect(clickTotal(page)).toHaveText("9");
  await expect(page.getByText("Pricing on alpha")).toBeVisible();
  await expect(page.getByText("Pricing on beta")).toBeVisible();
});
