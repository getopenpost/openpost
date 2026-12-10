import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";

import { authenticatePage, createWorkspace, registerUser } from "../../app/helpers";
import type { FilmScript } from "../films.spec";

// Theme Studio launch clip for X and LinkedIn, about 15 seconds.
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
    await film.click(dialog.getByText("Soft", { exact: true }));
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
    await film.click(page.getByRole("button", { name: "#7c3aed", exact: true }), { settle: 300 });
    await film.finishLine();

    await film.say("Then publish it for your team, or for each client.");
    await film.click(page.getByRole("button", { name: "Publish", exact: true }));
    await film.until(async () =>
      /Published/.test((await page.getByTestId("theme-editor-status").textContent()) ?? ""),
    );
    await film.zoom(1.5, { target: preview, ms: 1600 });
  },
};
