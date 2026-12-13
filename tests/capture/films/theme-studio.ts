import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";

import { authenticatePage, createWorkspace, registerUser } from "../../app/helpers";
import type { FilmScript } from "../films.spec";

// Theme Studio launch clip for X and LinkedIn, under 30 seconds.
export const themeStudio: FilmScript = {
  name: "theme-studio",
  async setup({ page, request }) {
    const { token } = await registerUser(request, `film-${randomUUID()}@example.com`);
    await createWorkspace(request, token, "Northwind Coffee");
    await authenticatePage(page, token);
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
    await page.goto("/themes");
    await expect(page.getByRole("button", { name: "New theme", exact: true })).toBeVisible();
  },
  async play(film) {
    const { page } = film;
    const preview = page.getByTestId("theme-preview");

    await film.wait(400);
    await film.say("OpenPost now has Theme Studio.");
    await film.click(page.getByRole("button", { name: "New theme", exact: true }));
    const dialog = page.getByRole("dialog");
    await film.until(() => dialog.isVisible());
    await film.zoom(1.25, {
      target: dialog.getByRole("textbox", { name: "Theme name", exact: true }),
    });
    await film.finishLine();

    await film.say("Pick a style, and drop in your brand color.");
    await film.click(dialog.getByRole("textbox", { name: "Theme name", exact: true }));
    await film.type("Northwind", { cps: 18 });
    await film.click(dialog.getByText("Dithered", { exact: true }));
    await film.click(dialog.getByRole("textbox", { name: "Brand color", exact: true }));
    await film.paste("#0D9488");
    await film.wait(250);
    await film.finishLine();
    await film.zoom(1, { ms: 800 });
    await film.click(dialog.getByRole("button", { name: "Create and edit", exact: true }));
    await film.until(async () => (await preview.getAttribute("aria-busy")) === "false");

    await film.say("Every screen updates live, as you shape it.");
    await film.click(page.getByRole("radio", { name: "Light", exact: true }), { settle: 450 });
    await film.click(page.getByRole("radio", { name: "Cream", exact: true }), { settle: 450 });
    await film.finishLine();

    const style = (name: string) => page.getByRole("radio", { name, exact: true });
    await film.say("Switch the whole look, from soft, to sharp, to editorial.");
    await film.click(style("Soft"), { settle: 900 });
    await film.click(style("Sharp"), { settle: 900 });
    await film.click(style("Editorial"), { settle: 900 });
    await film.finishLine();
    await film.click(style("Dithered"), { settle: 500 });

    await film.say("Then fine-tune it. Slide the accent hue,");
    await film.click(page.getByRole("tab", { name: "Fine-tune", exact: true }), { settle: 300 });
    const hue = page.getByRole("slider", { name: "Accent hue", exact: true });
    await film.drag(hue, await film.point(hue.locator("xpath=.."), { x: 0.8, y: 0.5 }), {
      ms: 1800,
      settle: 300,
    });
    await film.finishLine();

    await film.say("or set any single token, like a chart color.");
    const tokens = page.getByRole("tabpanel", { name: "Fine-tune" });
    await film.click(tokens.getByText("Foundation", { exact: true }), { settle: 300 });
    await film.click(tokens.getByText("Charts", { exact: true }), { settle: 300 });
    await film.click(tokens.getByRole("textbox", { name: "Chart 2", exact: true }));
    await film.paste("oklch(0.68 0.15 237)");
    await film.zoom(1.3, { target: preview.contentFrame().locator("main"), wait: true });
    await film.wait(900);
    await film.finishLine();

    await film.say("Check it on a phone, then publish it for your team, or for each client.");
    await film.zoom(1, { ms: 700 });
    await film.click(page.getByText("390", { exact: true }), { settle: 600 });
    await film.click(page.getByRole("button", { name: "Publish", exact: true }));
    await film.until(async () =>
      /Published/.test((await page.getByTestId("theme-editor-status").textContent()) ?? ""),
    );
    await film.zoom(1.5, { target: preview, ms: 1600 });
  },
};
