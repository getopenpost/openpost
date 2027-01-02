import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

async function openPosts(page: Page, request: Parameters<typeof registerUser>[0]) {
  const { token } = await registerUser(request, `browser-errors-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Browser errors");
  await authenticatePage(page, token);
  await page.goto("/publications");
  await expect(page.getByRole("heading", { level: 1, name: "Posts" })).toBeVisible();
}

test("a report names our own code and its page, not the framework around it", async ({
  page,
  request,
}) => {
  const reports: Record<string, unknown>[] = [];
  await page.route("**/diagnostics/public-config", (route) =>
    route.fulfill({ json: { enabled: true } }),
  );
  await page.route("**/diagnostics/report", (route) => {
    reports.push(route.request().postDataJSON());
    return route.fulfill({ json: { accepted: true, enabled: true } });
  });
  await openPosts(page, request);

  await page.evaluate(async () => {
    const scripts = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => name.includes("/_app/immutable/") && name.endsWith(".js"));
    let svelte = "";
    for (const script of new Set(scripts)) {
      const source = await (await fetch(script)).text();
      if (source.includes("https://svelte.dev/e/effect_update_depth_exceeded")) svelte = script;
    }
    if (!svelte) throw new Error("The build has no script with Svelte's runtime");
    const own = `${location.origin}/_app/immutable/nodes/46.example.js`;
    const error = new TypeError("private words");
    error.stack = [
      "TypeError: private words",
      `    at get (${svelte}:1:10)`,
      `    at onerror (${own}:2:30)`,
      `    at run (${svelte}:1:40)`,
      `    at open (${own}:5:60)`,
    ].join("\n");
    window.dispatchEvent(new ErrorEvent("error", { error, message: error.message }));
  });

  await expect.poll(() => reports.length).toBe(1);
  const module = "/_app/immutable/nodes/46.example.js";
  expect(reports[0]).toMatchObject({
    surface: "browser",
    operation: `${module}:2:30`,
    route: "/publications",
    error_kind: "type_error",
    frames: [
      { module, line: 2, column: 30 },
      { module, line: 5, column: 60 },
    ],
  });
  expect(JSON.stringify(reports)).not.toContain("private words");
});

test("autofill and a browser without service workers cause no errors", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator.serviceWorker, "register", {
      value: () => Promise.resolve(undefined),
    });
  });
  await openPosts(page, request);
  await page.evaluate(() => {
    for (const type of ["keydown", "keyup"])
      document.body.dispatchEvent(new Event(type, { bubbles: true }));
  });
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(errors).toEqual([]);
});
