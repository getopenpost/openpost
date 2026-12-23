import { expect, test } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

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

    // Paddle completes the payment as soon as its overlay opens.
    await page.route("https://cdn.paddle.com/paddle/v2/paddle.js", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `
          window.paddleOpens = 0;
          let notify;
          window.PaddleBillingV1 = window.Paddle = {
            Initialized: false,
            Environment: { set() {} },
            Initialize(options) { this.Initialized = true; notify = options.eventCallback; },
            Update() {},
            Checkout: {
              open() {
                window.paddleOpens += 1;
                queueMicrotask(() => notify({ name: "checkout.completed" }));
              },
              close() {},
            },
          };
        `,
      }),
    );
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
    await page.clock.install();
    await page.goto(`/checkout?attempt=${attemptID}`);
    await expect(page.getByRole("heading", { name: "Confirming your trial" })).toBeVisible();

    const delayed = page.getByText("Payment was submitted, but access is taking longer");
    await expect(async () => {
      await page.clock.runFor(1_000);
      await expect(delayed).toBeVisible({ timeout: 50 });
    }).toPass({ timeout: 20_000, intervals: [20] });

    confirmed = true;
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Your trial is ready" })).toBeVisible();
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
