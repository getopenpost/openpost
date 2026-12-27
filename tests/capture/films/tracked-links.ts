import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";

import { execute } from "../../app/database";
import {
  authenticatePage,
  createPublication,
  createWorkspace,
  registerUser,
} from "../../app/helpers";
import type { components } from "../../../apps/web/src/lib/api/types.js";
import type { Film } from "../film";
import type { FilmScript } from "../films.spec";
import { navigate } from "./navigation";

const domain = "go.northwind.coffee";

// Earlier campaigns, so the Clicks report has a month of history across links.
const campaigns = [
  {
    title: "Holiday gift cards",
    url: "https://northwind.coffee/gift-cards",
    campaign: "Holidays 2026",
    // Builds through December.
    day: "greatest(0, round(52*exp(-power(i-4,2)/60.0)))",
  },
  {
    title: "Winter menu",
    url: "https://northwind.coffee/menu",
    campaign: "Winter menu",
    // Launched three weeks ago and settles.
    day: "CASE WHEN i>23 THEN 0 ELSE round(8+30*exp(-power(i-20,2)/12.0)) END",
  },
  {
    title: "We're hiring baristas",
    url: "https://northwind.coffee/jobs",
    campaign: "Hiring",
    day: "CASE WHEN i>16 THEN 0 ELSE 3+(i*7)%5 END",
  },
];

// Share of each link's clicks per label.
const breakdowns = {
  referrer: [
    ["bsky.app", 0.36],
    ["instagram.com", 0.27],
    ["linkedin.com", 0.15],
    ["threads.net", 0.11],
    ["google.com", 0.07],
  ],
  country: [
    ["US", 0.44],
    ["GB", 0.19],
    ["PT", 0.13],
    ["DE", 0.09],
    ["CA", 0.08],
    ["BR", 0.05],
  ],
  device: [
    ["mobile", 0.7],
    ["desktop", 0.26],
    ["tablet", 0.04],
  ],
  browser: [
    ["Safari", 0.45],
    ["Chrome", 0.37],
    ["Firefox", 0.1],
    ["Edge", 0.06],
  ],
  os: [
    ["iOS", 0.43],
    ["Android", 0.27],
    ["macOS", 0.17],
    ["Windows", 0.12],
  ],
  hour: [
    ["07", 0.05],
    ["08", 0.12],
    ["09", 0.08],
    ["12", 0.14],
    ["13", 0.11],
    ["16", 0.07],
    ["19", 0.15],
    ["20", 0.13],
    ["22", 0.06],
  ],
} satisfies Record<string, [string, number][]>;

export async function prepareLaunch(
  { page, request }: Parameters<FilmScript["setup"]>[0],
  multi = false,
) {
  const email = `film-${randomUUID()}@example.com`;
  const { token } = await registerUser(request, email);
  const workspace = await createWorkspace(request, token, "Northwind Coffee");
  const account = randomUUID();
  const second = randomUUID();
  // Both films run serially against one disposable DB. Only one workspace can own the hostname.
  execute(`UPDATE tracked_link_domains SET status='disabled', is_default=false WHERE hostname='${domain}' AND created_by='film';
 INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${account}','${workspace.id}','northwind','bluesky','${account}','northwind.bsky.social','\\x00',true);
 UPDATE users SET display_name='Maya Lin', email='${multi ? "hello" : "maya"}@northwind.coffee' WHERE email='${email}';
 INSERT INTO tracked_link_domains (id,workspace_id,hostname,status,challenge,is_default,created_by,verified_at) VALUES ('${randomUUID()}','${workspace.id}','${domain}','active','film',true,'film',now());`);

  if (multi)
    execute(
      `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${second}','${workspace.id}','roastery','facebook','${second}','Northwind Coffee','\\x00',true);`,
    );
  const created = await request.post(`/api/v1/workspaces/${workspace.id}/links`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      request_id: randomUUID(),
      links: campaigns.map((c) => ({
        destination: c.url,
        title: c.title,
        campaign: c.campaign,
      })),
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { links }: components["schemas"]["TrackedLinkCreateOutputBody"] = await created.json();
  const statements = links.map((link, index) => {
    const { day, campaign } = campaigns[index];
    const daily = `INSERT INTO tracked_link_rollups (link_id,day,published,dimension,label,clicks,partial,updated_at)
 SELECT '${link.id}',current_date-i,true,'total','',(${day})::int,false,now() FROM generate_series(0,29) AS i;`;
    const total = `(SELECT sum(clicks) FROM tracked_link_rollups WHERE link_id='${link.id}' AND dimension='total')`;
    const rows = Object.entries({
      ...breakdowns,
      campaign: [[campaign, 1]] satisfies [string, number][],
    }).flatMap(([dimension, shares]) =>
      shares.map(
        ([label, share]) =>
          `('${link.id}',current_date,true,'${dimension}','${label}',round(${total}*${share})::int,false,now())`,
      ),
    );
    return `${daily}
 INSERT INTO tracked_link_rollups (link_id,day,published,dimension,label,clicks,partial,updated_at) VALUES ${rows.join(",")};`;
  });
  execute(statements.join("\n"));

  const draft = await createPublication(
    request,
    token,
    workspace.id,
    "Cold brew season is back. Order ahead and skip the line ☕",
    {
      title: "Cold brew launch",
      renditions: (multi ? [account, second] : [account]).map((social_account_id) => ({
        social_account_id,
      })),
    },
  );
  // The sample account has no real credentials. Show it as connected, as the capture fixtures do.
  await page.route("**/api/v1/capabilities/resolve", async (route) => {
    const response = await route.fetch();
    const body: components["schemas"]["ResolveCapabilitiesOutputBody"] = await response.json();
    for (const account of body.accounts ?? []) {
      account.issues = [];
      account.immediate_readiness = {
        ...account.immediate_readiness,
        blockers: [],
        state: "healthy",
        publishable: true,
      };
      account.scheduled_readiness = {
        ...account.scheduled_readiness,
        blockers: [],
        state: "healthy",
        publishable: true,
      };
    }
    await route.fulfill({ response, json: body });
  });
  await authenticatePage(page, token);
  await page.emulateMedia({
    colorScheme: "dark",
    reducedMotion: "no-preference",
  });
  return { draft, workspace, account, second, token };
}

export async function trackLaunchLink(film: Film, quick = false) {
  const { page } = film;
  const editor = page.getByRole("textbox", { name: "Post text", exact: true }).first();
  const preview = page.getByRole("complementary", { name: "Preview" });

  // Paste a link and track it.
  await film.wait(quick ? 240 : 500);
  await film.click(editor);
  await editor.press("End");
  await film.wait(300);
  await editor.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", " https://northwind.coffee/cold-brew");
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      }),
    );
  });
  const track = page.getByRole("button", { name: "Track", exact: true });
  await film.until(() => track.isVisible());
  await film.wait(quick ? 240 : 500);
  await film.click(track, { settle: 300 });
  await film.until(async () => ((await preview.textContent()) ?? "").includes(domain));
  await film.move(preview.getByText(domain).first(), { ms: 700 });
  await film.wait(quick ? 880 : 1400);
  const dismiss = page.getByRole("button", { name: "Close toast" });
  if (await dismiss.first().isVisible()) await film.click(dismiss.first(), { settle: 200 });
}

export async function showClicks(film: Film, quick = false) {
  const { page } = film;
  // The library, then every click across links.
  const library = page.getByTestId("link-library");
  await navigate(
    film,
    page.getByRole("link", { name: "Links", exact: true }).first(),
    library.getByRole("link", { name: /Holiday gift cards/ }),
  );
  await film.wait(quick ? 450 : 1100);
  const report = page.getByTestId("click-report");
  const chart = report.locator('[aria-label="Tracked link clicks"]').first();
  await navigate(film, page.getByRole("link", { name: "Clicks", exact: true }).first(), chart, 400);
  await film.wait(quick ? 450 : 900);

  // Hover across the month.
  await film.move(await film.point(chart, { x: 0.35, y: 0.55 }), { ms: 800 });
  await film.move(await film.point(chart, { x: 0.86, y: 0.4 }), {
    ms: 1600,
    straight: true,
  });
  await film.wait(900);

  return report;
}

// Tracked links launch clip for Reddit, X and LinkedIn.
export const trackedLinks: FilmScript = {
  name: "tracked-links",
  async setup(context) {
    const { page } = context;
    const { draft, workspace } = await prepareLaunch(context);
    await page.goto(`/publications/${draft.id}?workspace_id=${workspace.id}`);
    await expect(
      page.getByRole("textbox", { name: "Post text", exact: true }).first(),
    ).toContainText("Cold brew");
  },
  async play(film) {
    await trackLaunchLink(film);
    const report = await showClicks(film);
    // Finish with the links and referrers together.
    await film.scroll(report.locator("h3").first(), { ms: 1100, offset: 155 });
    await film.wait(1650);
  },
};
