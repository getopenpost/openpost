import { expect } from "@playwright/test";
import { execute } from "../../app/database";
import { composerDestinations, createPublication } from "../../app/helpers";
import type { FilmScript } from "../films.spec";
import { navigate } from "./navigation";
import { prepareLaunch, showClicks, trackLaunchLink } from "./tracked-links";

const stale = ["Black Friday promo v2", "Old opening hours", "Autumn menu edits"];
const plan = [
  "Roast day",
  "Meet Jo",
  "Brew guide",
  "Tasting night",
  "Winter menu",
  "Latte class",
  "Sunday hours",
];

export const soloFounderLoop: FilmScript = {
  name: "solo-founder-loop",
  async setup(context) {
    const { page, request } = context;
    const { token, workspace, account, second } = await prepareLaunch(context, true);
    for (const [i, title] of plan.entries()) {
      const planned = await createPublication(request, token, workspace.id, title, {
        renditions: [{ social_account_id: i % 2 ? account : second }],
      });
      // Show the whole week without putting past dates in Up next.
      execute(`UPDATE publications SET status='scheduled', scheduled_at=date_trunc('week',now())+interval '${i} days ${9 + (i % 4)} hours' WHERE id='${planned.id}';
        UPDATE publications SET status='published', actual_run_at=scheduled_at WHERE id='${planned.id}' AND scheduled_at<now();
        UPDATE renditions SET status=(SELECT status FROM publications WHERE id='${planned.id}') WHERE publication_id='${planned.id}';`);
    }
    for (const title of stale) {
      await createPublication(request, token, workspace.id, title, {
        renditions: [{ social_account_id: account }],
      });
    }
    await page.goto(`/publications?tab=drafts&workspace_id=${workspace.id}`);
    await expect(page.getByTestId("publication-list")).toContainText("Cold brew");
  },
  async play(film) {
    const { page } = film;
    const list = page.getByTestId("publication-list");
    await film.wait(600);
    await film.click(page.getByRole("button", { name: "Select drafts" }), { ms: 500 });
    for (const title of stale.toReversed()) {
      const row = list.locator("[data-post-id]").filter({ hasText: title });
      await film.click(row.getByRole("checkbox"), { ms: 350, settle: 100 });
    }
    await film.click(page.getByRole("button", { name: "Delete", exact: true }), {
      ms: 500,
      settle: 500,
    });
    const confirm = page.getByRole("dialog", { name: "Delete 3 drafts?" });
    await film.click(confirm.getByRole("button", { name: "Delete", exact: true }), {
      ms: 400,
      settle: 500,
    });
    await film.until(() => list.getByText(stale[0]!).isHidden());
    await navigate(
      film,
      list.getByRole("link", { name: /Cold brew/ }),
      page.getByRole("textbox", { name: "Post text", exact: true }).first(),
    );
    await trackLaunchLink(film, true);
    await navigate(
      film,
      composerDestinations(page).getByRole("tab", { name: /Facebook/ }),
      page.getByTestId("composer-account-preview"),
      450,
    );
    await film.wait(950);
    await navigate(
      film,
      page.getByRole("link", { name: "Posts", exact: true }).first(),
      list.getByText(/Cold brew/).first(),
    );
    await navigate(
      film,
      page.getByRole("link", { name: "Calendar", exact: true }),
      page.locator("[data-calendar-item]").first(),
      400,
    );
    await navigate(
      film,
      page.getByRole("button", { name: "Week", exact: true }),
      page.locator("[data-calendar-week-item]").first(),
      420,
    );
    await film.wait(1250);
    await showClicks(film, true);
  },
};
