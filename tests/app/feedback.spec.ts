import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

test("send feedback marks part of the page before the form opens", async ({ page, request }) => {
  const auth = await registerUser(request, `feedback-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Feedback workspace");
  await authenticatePage(page, auth.token);
  // The suite's server has no feedback destination; the browser flow is what is under test.
  await page.route("**/api/v1/feedback/config", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        recipient: "the OpenPost team",
        app_version: "e2e",
        max_message_characters: 4000,
        max_screenshot_bytes: 1_048_576,
        diagnostic_categories: ["Current route", "Recent errors"],
      },
    }),
  );
  let submitted: {
    category?: string;
    screenshot?: { data: string };
    diagnostics?: { failed_requests: unknown[] };
  } = {};
  await page.route("**/api/v1/feedback", (route) => {
    submitted = route.request().postDataJSON();
    return route.fulfill({
      json: { queued: true, job_id: "job", recipient: "the OpenPost team" },
    });
  });
  // An API failure before a reload still counts as a recent error.
  const failedOnce = page.waitForResponse((response) => response.status() === 500);
  await page.route(
    /\/api\/v1\/publications(\?|$)/,
    (route) => route.fulfill({ status: 500, json: { detail: "e2e failure" } }),
    { times: 1 },
  );
  await page.goto("/publications");
  await failedOnce;
  await page.reload();
  await expect(page.getByTestId("sidebar-new-post")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+Alt+KeyF");
  const marking = page.getByRole("dialog", { name: "Mark the part you mean" });
  await expect(marking).toBeVisible();
  await page.mouse.move(120, 120);
  await page.mouse.down();
  await page.mouse.move(420, 320, { steps: 5 });
  await page.mouse.up();

  const form = page.getByRole("dialog", { name: "Send feedback" });
  await expect(form).toBeVisible();
  await expect(marking).toHaveCount(0);
  await expect(form.getByRole("img", { name: "Include a screenshot" })).toBeVisible();
  await form.getByRole("button", { name: "Mark again" }).click();
  await expect(marking).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form).toBeVisible();

  await expect(form.getByRole("radio", { name: "Bug", exact: true })).toBeChecked();
  await form.getByRole("radio", { name: "Idea", exact: true }).click();
  await expect(form.getByRole("radio", { name: "Idea", exact: true })).toBeChecked();
  await form.getByRole("textbox").fill("Remember where I stopped scrolling.");
  await expect(form.getByRole("textbox")).toBeInViewport({ ratio: 1 });

  await form.getByRole("checkbox", { name: /Include diagnostics/ }).click();
  const send = form.getByRole("button", { name: "Send report" });
  await expect(send).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 710 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await send.click();
  await expect(form.getByText("Report received")).toBeVisible();
  expect(submitted.category).toBe("idea");
  expect(submitted.screenshot?.data.length).toBeGreaterThan(1000);
  expect(submitted.diagnostics?.failed_requests.length).toBeGreaterThan(0);
  await form.getByRole("button", { name: "Send another" }).click();
  await form.getByRole("textbox").fill("A date was missing.");
  await send.click();
  await expect(form.getByText("Report received")).toBeVisible();
  expect(submitted).toEqual({ category: "bug", message: "A date was missing." });
});
