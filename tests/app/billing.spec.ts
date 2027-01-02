import { expect, test, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

/** Stands in for Paddle's form: it prices what it is given and pays on command. */
async function fakePaddle(page: Page, options: { completesOnOpen?: boolean } = {}) {
  await page.route("https://cdn.paddle.com/paddle/v2/paddle.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        let notify;
        const state = (window.fakePaddle = {
          opens: 0,
          price: "",
          pay: () => notify({ name: "checkout.completed" }),
        });
        const price = (name, items) => {
          state.price = items[0].priceId;
          notify({
            name,
            data: {
              currency_code: "USD",
              items: [{ price_id: state.price }],
              totals: { total: 0 },
              recurring_totals: { total: state.price.endsWith("annual") ? 290 : 29, tax: 0 },
            },
          });
        };
        window.PaddleBillingV1 = window.Paddle = {
          Initialized: false,
          Environment: { set() {} },
          Initialize(setup) { this.Initialized = true; notify = setup.eventCallback; },
          Update() {},
          Checkout: {
            open(checkout) {
              state.opens += 1;
              queueMicrotask(() =>
                ${options.completesOnOpen ? "state.pay()" : 'price("checkout.loaded", checkout.items)'},
              );
            },
            updateCheckout(checkout) { queueMicrotask(() => price("checkout.updated", checkout.items)); },
            close() {},
          },
        };
      `,
    }),
  );
}

async function paddleState(page: Page): Promise<{ opens: number; price: string }> {
  // The checkout page loads Paddle itself, after the order summary shows.
  await page.waitForFunction(() => Reflect.has(window, "fakePaddle"));
  return page.evaluate(() => {
    const { opens, price } = Reflect.get(window, "fakePaddle");
    return { opens, price };
  });
}

test.describe("billing recovery", () => {
  interface BillingRecoveryFixture {
    organization_id: string;
    workspace_id: string;
    provider: "paddle";
    status: "active" | "past_due";
    plan_id: string;
    can_manage_billing: boolean;
    access_restricted: boolean;
    past_due_since?: string;
    cancel_at_period_end: boolean;
    limits: Record<string, number>;
    usage: Record<string, number>;
    period_start: string;
    provider_costs: unknown[];
  }

  test("failed-payment recovery stays account-wide, permission-aware, and clears from provider truth", async ({
    page,
    request,
  }) => {
    const unique = Date.now().toString(36);
    const auth = await registerUser(request, `billing-recovery-${unique}@example.com`);
    const workspace = await createWorkspace(request, auth.token, `Billing recovery ${unique}`);
    let billingStatus: BillingRecoveryFixture = {
      organization_id: workspace.organization_id,
      workspace_id: workspace.id,
      provider: "paddle",
      status: "past_due",
      plan_id: "team",
      can_manage_billing: true,
      access_restricted: true,
      past_due_since: "2026-08-09T12:00:00Z",
      cancel_at_period_end: false,
      limits: {},
      usage: {},
      period_start: "2026-08-01T00:00:00Z",
      provider_costs: [],
    };
    const recoveryRequests: unknown[] = [];

    // Billing recovery is hosted-only, and the page learns its edition from this tag.
    await page.route(
      (url) => ["/publications", "/settings"].includes(url.pathname),
      async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        await route.fulfill({
          response,
          body: html.replace("<head>", '<head><meta name="openpost-edition" content="cloud">'),
        });
      },
    );
    await page.route("**/api/v1/billing/status?**", async (route) => {
      await route.fulfill({
        contentType: "application/json",
        json: billingStatus,
      });
    });
    await page.route("**/api/v1/billing/portal", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      recoveryRequests.push(route.request().postDataJSON());
      await route.fulfill({
        contentType: "application/json",
        json: { url: "/settings?tab=plan&recovery=1" },
      });
    });

    await authenticatePage(page, auth.token);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/publications");

    const notice = page.locator("[data-sonner-toast]", { hasText: "Payment action required" });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Payment action required");
    await expect(notice).toContainText("Past due since");
    await expect(notice).toContainText("paid plan access is restricted");

    await notice.getByRole("button", { name: "Update payment method" }).click();
    await expect(page).toHaveURL(/\/settings\?tab=plan&recovery=1$/);
    expect(recoveryRequests).toEqual([
      {
        workspace_id: workspace.id,
        purpose: "update_payment_method",
      },
    ]);

    const recoveryCard = page.getByTestId("billing-recovery-card");
    await expect(recoveryCard).toBeVisible();
    await expect(recoveryCard).toContainText("Payment recovery");
    await expect(recoveryCard).toContainText(
      "OpenPost restores paid-plan access after Paddle confirms recovery.",
    );
    await expect(recoveryCard.getByRole("button", { name: "Update payment method" })).toBeVisible();

    billingStatus = {
      ...billingStatus,
      status: "active",
      access_restricted: false,
      past_due_since: undefined,
    };
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId("billing-recovery-card")).toHaveCount(0);

    billingStatus = {
      ...billingStatus,
      status: "past_due",
      can_manage_billing: false,
      access_restricted: true,
      past_due_since: "2026-08-09T12:00:00Z",
    };
    await page.goto("/publications");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(
      "Ask an organization owner or admin to update the payment method.",
    );
    await expect(notice.getByRole("button", { name: "Update payment method" })).toHaveCount(0);
    expect(recoveryRequests).toHaveLength(1);
  });

  test("a workspace without a plan stays on payment, where the last choice wins", async ({
    page,
    request,
  }) => {
    const unique = Date.now().toString(36);
    const auth = await registerUser(request, `checkout-choice-${unique}@example.com`);
    const workspace = await createWorkspace(request, auth.token, `Checkout choice ${unique}`);
    let paid = false;
    let chosen: { plan_id: string; billing_period: string } | undefined;
    await fakePaddle(page);
    await page.route("**/api/v1/billing/status?*", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: {
          ...(await response.json()),
          chosen_plan_id: chosen?.plan_id,
          chosen_billing_period: chosen?.billing_period,
        },
      });
    });
    await page.route(/\/api\/v1\/app\/bootstrap/, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const item of body.workspaces) item.plan_required = !paid;
      await route.fulfill({ response, json: body });
    });
    await page.route("**/api/v1/billing/checkout", (route) => {
      const { plan_id, billing_period } = route.request().postDataJSON();
      chosen = { plan_id, billing_period };
      return route.fulfill({
        json: {
          id: `chkat_${unique}`,
          url: "",
          workspace_id: workspace.id,
          plan_id,
          billing_period,
          provider_price_id: `pri_${plan_id}_${billing_period}`,
          trial_ends_at: new Date(Date.now() + 14 * 86_400_000).toISOString(),
          customer_email: `checkout-choice-${unique}@example.com`,
          environment: "sandbox",
          client_token: "test_token",
          return_url: "/checkout?status=success",
        },
      });
    });
    await page.route(`**/api/v1/billing/checkout/chkat_${unique}/return`, (route) => {
      paid = true;
      return route.fulfill({
        json: {
          status: "success",
          consumed: true,
          workspace_id: workspace.id,
          plan_id: "founder",
          billing_period: "monthly",
        },
      });
    });

    await authenticatePage(page, auth.token);
    await page.goto("/");
    await expect(page).toHaveURL(/\/checkout/);
    await expect(page.getByRole("heading", { name: "Start your free trial" })).toBeVisible();
    await expect(page.getByRole("link", { name: "New post" })).toHaveCount(0);

    const yearly = page.getByRole("button", { name: /^Yearly/ });
    const monthly = page.getByRole("button", { name: "Monthly", exact: true });
    await yearly.click();
    await monthly.click();
    await yearly.click();
    await expect(page.getByTestId("order-summary")).toContainText("$290/year");
    await monthly.click();
    await expect(page.getByTestId("order-summary")).toContainText("$29/month");
    await expect.poll(async () => (await paddleState(page)).price).toBe("pri_founder_monthly");
    await expect.poll(() => new URL(page.url()).searchParams.get("billing_period")).toBe("monthly");
    expect((await paddleState(page)).opens, "changing plan keeps the card that was typed").toBe(1);

    await page.getByRole("radio", { name: "Team" }).click();
    await yearly.click();
    await expect.poll(async () => (await paddleState(page)).price).toBe("pri_team_annual");
    await page.goto("/calendar");
    await expect(page).toHaveURL(/\/checkout/);
    await expect(page.getByRole("radio", { name: "Team" })).toBeChecked();
    await expect(yearly).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await paddleState(page)).price).toBe("pri_team_annual");
    await page.evaluate(() => Reflect.get(window, "fakePaddle").pay());
    await page.getByRole("link", { name: "Write a new post" }).click();
    await expect(page.getByRole("textbox", { name: "Post text" })).toBeVisible();
  });

  test("checkout outlives a server restart, and a slow confirmation never reopens payment", async ({
    page,
    request,
  }) => {
    const unique = Date.now().toString(36);
    const auth = await registerUser(request, `checkout-retry-${unique}@example.com`);
    const workspace = await createWorkspace(request, auth.token, `Checkout retry ${unique}`);
    const attemptID = `chkat_${unique}`;
    let confirmed = false;
    let restarting = true;

    await fakePaddle(page, { completesOnOpen: true });
    await page.route(`**/api/v1/billing/checkout/${attemptID}`, (route) => {
      if (restarting) {
        restarting = false;
        return route.fulfill({ status: 502, contentType: "text/html", body: "Bad Gateway" });
      }
      return route.fulfill({
        json: {
          id: attemptID,
          url: "",
          workspace_id: workspace.id,
          plan_id: "founder",
          billing_period: "monthly",
          provider_price_id: "pri_test",
          customer_email: `checkout-retry-${unique}@example.com`,
          environment: "sandbox",
          client_token: "test_token",
          return_url: `/checkout?status=success&attempt=${attemptID}`,
        },
      });
    });
    await page.route(`**/api/v1/billing/checkout/${attemptID}/return`, (route) =>
      route.fulfill({
        json: {
          status: confirmed ? "success" : "pending",
          consumed: confirmed,
          workspace_id: workspace.id,
          plan_id: "founder",
          billing_period: "monthly",
        },
      }),
    );

    await authenticatePage(page, auth.token);
    await page.route(`/checkout?attempt=${attemptID}`, async (route) => {
      const response = await route.fetch();
      const html = await response.text();
      await route.fulfill({
        response,
        body: html.replace("<head>", '<head><meta name="openpost-edition" content="cloud">'),
      });
    });
    await page.clock.install();
    await page.goto(`/checkout?attempt=${attemptID}`);
    await expect(page.getByRole("heading", { name: "Confirming your trial" })).toBeVisible();

    const delayed = page.getByText("Payment was submitted, but access is taking longer");
    await expect(async () => {
      await page.clock.runFor(1_000);
      await expect(delayed).toBeVisible({ timeout: 50 });
    }).toPass({ timeout: 20_000, intervals: [20] });

    await page.getByRole("button", { name: "Message Rodrigo" }).click();
    const message = page.getByRole("dialog", { name: "Message Rodrigo" });
    await expect(message).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(message).not.toBeVisible();
    confirmed = true;
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Your trial is ready" })).toBeVisible();
    await expect(page.getByText(/founder of OpenPost/)).toBeVisible();
    // A second open would start another Paddle subscription for the same checkout.
    expect((await paddleState(page)).opens).toBe(1);
  });
});

test.describe("plan change", () => {
  test("someone sees Paddle's amounts before switching to yearly, and again when they move", async ({
    page,
    request,
  }) => {
    const unique = Date.now().toString(36);
    const auth = await registerUser(request, `plan-change-${unique}@example.com`);
    const workspace = await createWorkspace(request, auth.token, `Plan change ${unique}`);
    let period = "monthly";
    let dueNow = "26840";
    const changes: unknown[] = [];

    await page.route(
      (url) => url.pathname === "/settings",
      async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        await route.fulfill({
          response,
          body: html.replace("<head>", '<head><meta name="openpost-edition" content="cloud">'),
        });
      },
    );
    await page.route("**/api/v1/billing/status?**", (route) =>
      route.fulfill({
        json: {
          organization_id: workspace.organization_id,
          workspace_id: workspace.id,
          provider: "paddle",
          status: "active",
          plan_id: "founder",
          billing_period: period,
          ai_allowance: {
            available: true,
            limit_usd: 10,
            used_microusd: 8210000,
            reset_at: "2027-02-01T00:00:00Z",
            by_feature_microusd: { pictures: 8000000, writing: 210000 },
          },
          current_period_end: "2027-01-19T12:00:00Z",
          can_manage_billing: true,
          access_restricted: false,
          cancel_at_period_end: false,
          limits: {},
          usage: {},
          provider_costs: [],
        },
      }),
    );
    const change = () => ({
      plan_id: "founder",
      billing_period: "annual",
      currency_code: "USD",
      due_now: dueNow,
      unused_credit: "2160",
      balance_used: "0",
      credit_to_balance: "0",
      next_total: "29000",
      recurring_total: "29000",
      recurring_tax: "5423",
      next_billed_at: "2027-12-23T12:00:00Z",
      trialing: false,
      effective: "now",
    });
    await page.route("**/billing/plan/preview", (route) => route.fulfill({ json: change() }));
    await page.route("**/billing/plan", (route) => {
      changes.push(route.request().postDataJSON());
      if (changes.length === 1) {
        dueNow = "27500";
        return route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          json: {
            status: 409,
            title: "Conflict",
            code: "plan_change_amount_changed",
            detail: "The amount changed since you opened this. Check it again.",
          },
        });
      }
      period = "annual";
      return route.fulfill({ json: change() });
    });

    await authenticatePage(page, auth.token);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/settings?tab=plan");

    const plan = page.getByTestId("billing-plan-usage");
    await expect(plan).toContainText("$29/month");
    await page.setViewportSize({ width: 320, height: 780 });
    await expect(plan.getByRole("progressbar", { name: "AI" })).toBeVisible();
    await plan.getByText("AI usage by feature").click();
    await expect(plan).toContainText("$8.21 / $10");
    await expect(plan).toContainText("February 1");
    await expect(plan.getByText("Pictures", { exact: true })).toBeVisible();
    await expect(plan).toContainText("$8.00");
    expect(await plan.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 390, height: 844 });
    await plan.getByRole("button", { name: "Switch to yearly" }).click();
    const dialog = page.getByRole("dialog", { name: "Switch to yearly" });
    await expect(dialog).toContainText("You pay $268.40 today.");
    await expect(dialog).toContainText("$21.60");
    await expect(dialog).toContainText("$290 a year");

    const confirm = dialog.getByRole("button", { name: "Switch to yearly" });
    await confirm.click();
    await expect(dialog).toContainText("The amount changed");
    await expect(dialog).toContainText("You pay $275 today.");
    await confirm.click();

    await expect(dialog).toHaveCount(0);
    await expect(plan).toContainText("$290/year");
    await expect(plan.getByRole("button", { name: "Switch to monthly" })).toBeVisible();
    const choice = { plan_id: "founder", billing_period: "annual", expected_currency: "USD" };
    expect(changes).toEqual([
      { ...choice, expected_due_now: "26840" },
      { ...choice, expected_due_now: "27500" },
    ]);
  });
});
