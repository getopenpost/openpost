import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { execute } from "../../app/database";
import { authenticatePage, createWorkspace, registerUser } from "../../app/helpers";
import type { FilmScript } from "../films.spec";

import { navigate } from "./navigation";

const post = "Cold brew is back on tap. Bring your own bottle for a refill this weekend.";
const question = "Can I bring a one litre bottle on Saturday?";
const answer = "Yes, Clara! Bring it in any time from 8 to 4.";
const threads = [
  ["Rui Costa", "Any chance of a decaf blend?", "Our December espresso blend just landed."],
  ["Clara Silva", question, post],
  ["Nina Park", "Will you run this again in January?", "Join us for a Saturday morning tasting."],
  [
    "Leo Ramos",
    "Just tried the new roast. So good!",
    "Notes of dark chocolate and cherry in every cup.",
  ],
  ["Ines Gomes", "Do you ship to Porto?", "Our winter gift sets are ready."],
];

export const externalCommentsInbox: FilmScript = {
  name: "external-comments-inbox",
  async setup({ page, request }) {
    const email = "maya@northwind.example";
    const { token } = await registerUser(request, email);
    const { id: workspace } = await createWorkspace(request, token, "Northwind Coffee");
    const account = randomUUID();
    execute(`UPDATE users SET display_name='Maya Lin' WHERE email='${email}';
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active)
    VALUES ('${account}','${workspace}','northwind','bluesky','did:plc:northwind','northwind.bsky.social','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES ('${account}','${workspace}','engagement',true,now());
    INSERT INTO account_external_comment_settings(social_account_id,workspace_id,enabled) VALUES ('${account}','${workspace}',false);`);
    // External comments have no OpenPost rendition. The post context comes from the sync checkpoint.
    const comments = threads.map(([name, body, excerpt], i) => {
      const id = randomUUID();
      const remote = randomUUID();
      execute(`INSERT INTO external_post_engagement_sync_states(id,workspace_id,social_account_id,platform,external_post_id,post_excerpt,post_url,status,last_success_at)
      VALUES ('${randomUUID()}','${workspace}','${account}','bluesky','${remote}','${excerpt}','https://bsky.app/profile/northwind.bsky.social/post/${remote}','ok',now());
      INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,conversation_remote_id,kind,subject_json,author_name,author_handle,body,can_reply,can_like,remote_created_at,last_seen_at)
      VALUES ('${id}','${workspace}','${account}','bluesky','${id}','${remote}','comment','${JSON.stringify({ kind: "post", remote_id: remote })}','${name}','${name!.split(" ")[0]!.toLowerCase()}.bsky.social','${body}',true,true,now()-interval '${4 + i * 13} minutes',now());`);
      return id;
    });
    // Keep the sample reply inside the capture. The real inbox still marks the item read.
    const job = randomUUID();
    await page.route("**/api/v1/provider-readiness?**", (route) =>
      route.fulfill({
        json: {
          providers: [
            {
              provider: "bluesky",
              configured_app_state: "ready",
              connected_accounts: 1,
              blocking_issues: [],
              next_actions: [],
            },
          ],
        },
      }),
    );
    await page.route("**/api/v1/engagement?**", async (route) => {
      const response = await route.fetch();
      const inbox = await response.json();
      await route.fulfill({ response, json: { ...inbox, sync_states: [] } });
    });
    await page.route("**/api/v1/engagement/refresh", (route) =>
      route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
    );
    await page.route(`**/api/v1/engagement/${comments[1]}/actions`, (route) =>
      route.fulfill({ json: { status: "queued", job_id: job } }),
    );
    await page.route(`**/api/v1/jobs/${job}`, (route) =>
      route.fulfill({ json: { id: job, status: "completed" } }),
    );
    await authenticatePage(page, token);
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
    await page.goto("/settings?tab=accounts");
    await expect(page.getByTestId(`account-card-${account}`)).toBeVisible();
  },
  async play(film) {
    const { page } = film;
    await film.wait(500);
    await film.click(page.getByRole("button", { name: /^Actions for/ }).first(), { settle: 300 });
    await film.click(page.getByRole("menuitem", { name: "Account details", exact: true }), {
      settle: 500,
    });
    const drawer = page.getByTestId("account-settings-drawer");
    const toggle = drawer.getByRole("switch", {
      name: /Include comments on posts outside OpenPost/,
    });
    await film.scroll(toggle, { offset: 280, ms: 850 });
    await film.wait(620);
    await film.click(toggle, { settle: 780 });
    await expect(toggle).toBeChecked();
    await film.click(drawer.getByRole("button", { name: "Save details" }), { settle: 700 });
    await film.until(() => drawer.isHidden());

    const row = page.locator("[data-inbox-row]").filter({ hasText: "Clara Silva" });
    await navigate(film, page.getByRole("link", { name: /^Inbox/ }).first(), row);
    await film.wait(580);
    await film.click(row, { settle: 700 });
    await expect(page.getByTestId("inbox-post-context")).toContainText(post);
    const reply = page.locator("[data-inbox-conversation] [data-inbox-reply]");
    await film.click(reply);
    await film.type(answer, { cps: 14 });
    await film.wait(900);
    await film.click(page.getByRole("button", { name: "Send reply", exact: true }), {
      settle: 1200,
    });
    await film.until(() => row.isHidden());
  },
};
