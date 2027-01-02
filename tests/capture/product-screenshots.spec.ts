import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  assignBuiltInTheme,
  authenticatePage,
  createWorkspace,
  registerUser,
  renameDocument,
} from "../app/helpers";
import { execute } from "../app/database";

const captureEnabled = process.env.OPENPOST_UPDATE_PRODUCT_SCREENSHOTS === "1";
const screenshotDirectory =
  process.env.OPENPOST_PRODUCT_SCREENSHOT_DIRECTORY ??
  fileURLToPath(new URL("../../assets/screenshots/", import.meta.url));
import {
  fixtureDirectory,
  captureViewport,
  assertCaptureViewport,
  fixedNow,
  rasterFixtureFiles,
  connectionReadiness,
  providerFixtures,
  uploadImageFixture,
  installLocalVideoWorkspace,
  createVideoEditorProject,
  prepareProductPage,
  installCaptureDestinations,
} from "../app/product-capture-fixtures";

test.describe("product screenshot capture", () => {
  // Route fixtures must own every request; service worker behavior is covered by pwa.spec.ts.
  test.use({ serviceWorkers: "block" });
  test.setTimeout(120_000);

  let auth: Awaited<ReturnType<typeof registerUser>>;
  let workspace: { id: string };
  let backgroundMediaID: string;
  let logoMediaID: string;

  async function createCaptureWorkspace(request: APIRequestContext, name: string) {
    const auth = await registerUser(request, `product-capture-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, name);
    const [backgroundMediaID, logoMediaID] = await Promise.all([
      uploadImageFixture(
        request,
        auth.token,
        workspace.id,
        "lisbon-tram.png",
        await readFile(join(fixtureDirectory, rasterFixtureFiles["lisbon-tram"])),
      ),
      uploadImageFixture(
        request,
        auth.token,
        workspace.id,
        "logo.png",
        await readFile(join(fixtureDirectory, rasterFixtureFiles["openpost-logo"])),
      ),
    ]);
    return { auth, workspace, backgroundMediaID, logoMediaID };
  }

  test.beforeAll(async ({ request }) => {
    ({ auth, workspace, backgroundMediaID, logoMediaID } = await createCaptureWorkspace(
      request,
      "Personal",
    ));
  });

  test.skip(
    !captureEnabled,
    "Run bun run capture:product-screenshots to update canonical product images.",
  );

  test.use({
    actionTimeout: 15_000,
    viewport: captureViewport,
    deviceScaleFactor: 2,
    colorScheme: "dark",
    locale: "en-US",
    timezoneId: "Europe/Lisbon",
  });

  for (const captureScheme of ["dark", "light"] as const) {
    test(`captures workflow authoring in ${captureScheme} mode`, async ({ page }) => {
      await mkdir(screenshotDirectory, { recursive: true });
      await authenticatePage(page, auth.token);
      await page.addInitScript((scheme) => {
        localStorage.setItem("mode-watcher-mode", scheme);
      }, captureScheme);
      await page.emulateMedia({ colorScheme: captureScheme, reducedMotion: "reduce" });
      await page.clock.setFixedTime(new Date(fixedNow));
      await installCaptureDestinations(page, workspace.id);
      // Open templates directly: the other color scheme's capture may already have saved
      // workflows, which replaces the empty-state template button.
      await page.goto("/workflows?tab=templates");
      await page.getByRole("button", { name: "Announce a GitHub release", exact: true }).click();
      await page.getByRole("button", { name: "Create workflow", exact: true }).click();
      await page.getByLabel("Workflow name", { exact: true }).fill("Release announcements");
      await page.getByRole("button", { name: /^Needs attention/ }).click();
      await page.getByLabel("GitHub repository", { exact: true }).fill("getopenpost/openpost");
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Back to canvas", exact: true }).click();
      await page.getByRole("button", { name: "Create draft Needs attention", exact: true }).click();
      await page.getByTestId("composer-account-control").click();
      await page.getByRole("button", { name: /^Shortform writing/ }).click();
      await expect(page.getByTestId("composer-account-control")).not.toContainText(
        "Choose accounts",
      );
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Back to canvas", exact: true }).click();
      await expect(page.getByRole("button", { name: /^Needs attention/ })).toHaveCount(0);
      const nodes = page.locator(".svelte-flow__node");
      await expect(nodes).toHaveCount(3);
      const bounds = await nodes.evaluateAll((elements) => {
        const boxes = elements.map((element) => element.getBoundingClientRect());
        const x = Math.min(...boxes.map((box) => box.left)) - 36;
        const y = Math.min(...boxes.map((box) => box.top)) - 64;
        return {
          x,
          y,
          width: Math.max(...boxes.map((box) => box.right)) - x + 88,
          height: Math.max(...boxes.map((box) => box.bottom)) - y + 64,
        };
      });
      await page.screenshot({
        path: join(screenshotDirectory, `workflows-detail-${captureScheme}.png`),
        clip: bounds,
        animations: "disabled",
        caret: "hide",
        scale: "device",
      });
      await page.getByRole("button", { name: "Create draft Social Set", exact: true }).click();
      await expect(page.getByLabel("Post text", { exact: true })).toBeVisible();
      await captureDetail(
        page.locator("[data-workflow-inspector]"),
        `workflows-node-${captureScheme}.png`,
        0,
      );

      const created = await page.request.post(`/api/v1/workflows?workspace_id=${workspace.id}`, {
        headers: { Authorization: `Bearer ${auth.token}` },
        data: {
          name: "Release announcements",
          description:
            "Announce breaking changes after approval, or save a short update with a tracking link.",
          expected_revision: 0,
          definition: {
            schema: 1,
            source: { kind: "github_release", repository: "getopenpost/openpost" },
            steps: [
              {
                id: "major",
                kind: "condition",
                name: "Breaking change?",
                inputs: {
                  left: { reference: "source.body" },
                  operator: { literal: "contains" },
                  right: { literal: "Breaking" },
                },
                then: [
                  {
                    id: "launch_write",
                    kind: "ai_text",
                    name: "Explain migration",
                    inputs: {
                      text: { reference: "source.body" },
                      instructions: {
                        literal:
                          "Explain the breaking changes and migration steps. Use only the supplied release notes.",
                      },
                    },
                  },
                  {
                    id: "launch_draft",
                    kind: "create_draft",
                    name: "Draft announcement",
                    inputs: {
                      text: { reference: "launch_write.text" },
                      title: { reference: "source.title" },
                      social_set_id: { literal: "social-set-shortform" },
                    },
                  },
                  {
                    id: "launch_review",
                    kind: "approval",
                    name: "Approve post",
                    inputs: { publication_id: { reference: "launch_draft.id" } },
                  },
                  {
                    id: "launch_schedule",
                    kind: "schedule",
                    name: "Schedule in 1 hour",
                    inputs: {
                      publication_id: { reference: "launch_review.publication_id" },
                      revision: { reference: "launch_review.revision" },
                      minutes: { literal: 60 },
                    },
                  },
                ],
                else: [
                  {
                    id: "update_text",
                    kind: "text",
                    name: "Shorten notes",
                    inputs: {
                      text: { reference: "source.body" },
                      operation: { literal: "truncate" },
                      limit: { literal: 240 },
                    },
                  },
                  {
                    id: "update_link",
                    kind: "tracking_link",
                    name: "Add tracking link",
                    inputs: {
                      url: { reference: "source.url" },
                      source: { literal: "social" },
                      medium: { literal: "organic" },
                      campaign: { reference: "source.title" },
                    },
                  },
                  {
                    id: "update_draft",
                    kind: "create_draft",
                    name: "Save update for later",
                    inputs: {
                      text: { literal: "{{update_text.text}}\n\n{{update_link.url}}" },
                      title: { reference: "source.title" },
                      social_set_id: { literal: "social-set-shortform" },
                    },
                  },
                ],
              },
            ],
          },
        },
      });
      expect(created.ok(), await created.text()).toBeTruthy();
      const workflow = await created.json();
      await page.goto(`/workflows/${workflow.id}`);
      await page.getByRole("button", { name: "Organize", exact: true }).click();
      await expect(nodes).toHaveCount(9);
      await expect(page.getByText("Yes", { exact: true })).toHaveCount(1);
      await expect(page.getByText("No", { exact: true })).toHaveCount(1);
      // Space the two paths using the same drag gesture as the editor.
      for (const [prefix, suffixes, offset] of [
        ["launch", ["write", "draft", "review", "schedule"], -120],
        ["update", ["text", "link", "draft"], 120],
      ] as const) {
        for (const suffix of suffixes) {
          const target = page.locator(`.svelte-flow__node[data-id="${prefix}_${suffix}"]`);
          const box = await target.boundingBox();
          if (!box) throw new Error("Workflow node is not visible");
          await page.mouse.move(box.x + 80, box.y + 24);
          await page.mouse.down();
          await page.mouse.move(box.x + 80, box.y + 24 + offset, { steps: 12 });
          await page.mouse.up();
        }
      }
      await page.getByRole("button", { name: "Fit canvas", exact: true }).click();
      await capture(page, `workflows-${captureScheme}.png`, [
        page.getByRole("button", { name: "Breaking change? Condition", exact: true }),
        page.getByRole("button", { name: "Explain migration AI text", exact: true }),
        page.getByRole("button", { name: "Shorten notes Transform text", exact: true }),
        page.getByRole("button", { name: "Schedule in 1 hour After 60 min", exact: true }),
        page.getByRole("button", { name: "Save update for later Social Set", exact: true }),
      ]);
    });

    test(`captures the two-post thread in ${captureScheme} mode`, async ({ page, request }) => {
      await mkdir(screenshotDirectory, { recursive: true });
      const studio = await createCaptureWorkspace(request, "Studio");
      await assignBuiltInTheme(request, studio.auth.token, studio.workspace.id, "dither-blue");
      const fixtures = await prepareProductPage({
        page,
        request,
        ...studio,
        scheme: captureScheme,
        composerAccountIDs: ["account-threads", "account-x", "account-bluesky"],
      });
      fixtures.enableEditorMedia();
      await page.goto("/");
      const composer = page.getByTestId("text-thread-composer-content");
      await expect(
        page.getByTestId("composer-account-control").getByTestId("composer-account-icon"),
      ).toHaveCount(3);
      await page
        .locator("#post-textarea-0")
        .fill("I went out to photograph Lisbon at golden hour. Missed it by 40 minutes.");
      await composer.getByRole("button", { name: "Add media" }).click();
      const picker = page.getByRole("dialog");
      await picker.getByRole("tab", { name: "Library" }).click();
      await picker.getByRole("button", { name: "Select lisbon-tram.png" }).click();
      await picker.getByRole("button", { name: "Add media", exact: true }).click();
      await composer.getByRole("button", { name: "Add post", exact: true }).click();
      const second = page.locator("#post-textarea-1");
      await second.fill(
        "Then the tram pulled up and lit the whole street for me. This one's going on the cover of the new print collection.",
      );
      await page.mouse.move(0, 0);
      // The accounts are checked again after the last change.
      await expect(page.getByTestId("composer-primary-delivery-action")).toBeEnabled();
      await capture(page, `main-${captureScheme}.png`, [
        page.getByTestId("desktop-composer-controls"),
        composer.getByRole("button", { name: "Remove media" }),
        second,
      ]);
      await frameReadmeHero(page, captureScheme);
    });

    test(`captures current product surfaces in ${captureScheme} mode`, async ({
      page,
      request,
    }) => {
      await mkdir(screenshotDirectory, { recursive: true });
      const fixtures = await prepareProductPage({
        page,
        request,
        auth,
        workspace,
        backgroundMediaID,
        logoMediaID,
        scheme: captureScheme,
      });
      const studySOSVideo = await readFile(join(fixtureDirectory, "study-sos-demo.mp4"));
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));

      await page.goto("/");
      await expect(page.getByTestId("compose-shell")).toBeVisible();
      await expect(page.getByText("me@rgo.pt", { exact: true }).first()).toBeVisible();
      await expect(page.getByTestId("composer-account-loading")).toHaveCount(0);
      await expect(
        page.getByTestId("composer-account-control").getByTestId("composer-account-icon"),
      ).toHaveCount(3);
      // YouTube needs video, so the text composer offers the other five accounts.
      await expect(page.getByTestId("composer-account-control")).toContainText("+2");
      const composer = page.getByTestId("text-thread-composer-content");
      await composer.getByRole("button", { name: "Add media" }).click();
      const mediaPicker = page.getByRole("dialog");
      await mediaPicker.getByRole("tab", { name: "Meme", exact: true }).click();
      await mediaPicker.getByRole("tab", { name: "Templates", exact: true }).click();
      await mediaPicker.getByRole("textbox", { name: "Search templates" }).fill("Drake");
      await mediaPicker
        .getByRole("button", {
          name: "Use the Drakeposting template",
          exact: true,
        })
        .click();
      await mediaPicker
        .getByRole("textbox", { name: "Caption 1", exact: true })
        .fill("Writing the same post five times");
      const memePreview = mediaPicker.getByRole("img", {
        name: "Drakeposting",
      });
      const previewResponse = page.waitForResponse(
        (response) => response.url().includes("/memes/preview") && response.ok(),
      );
      await mediaPicker
        .getByRole("textbox", { name: "Caption 2", exact: true })
        .fill("One draft. Every channel.");
      await previewResponse;
      await expect(mediaPicker.locator('[aria-busy="true"]')).toHaveCount(0);
      await expect
        .poll(() =>
          memePreview.evaluate(
            (image: HTMLImageElement) => image.complete && image.naturalWidth > 0,
          ),
        )
        .toBe(true);
      await captureDetail(mediaPicker, `meme-creator-detail-${captureScheme}.png`, 0);
      await page.keyboard.press("Escape");

      await page.goto(`/publications?tab=drafts&workspace=${workspace.id}`);
      await expect(page.getByTestId("publication-list")).toContainText(
        "Finally moved over to Wayland",
      );
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: captureViewport.height });
        await page.screenshot({
          path: `.impeccable/review/dither-migration/publications-populated-${width}-${captureScheme}.png`,
        });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      }
      await page.setViewportSize(captureViewport);
      await page.goto(`/calendar?workspace=${workspace.id}`);
      await expect(page.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
      await expect(page.getByTestId("calendar-period")).toHaveText("August 2026");
      await expect(page.locator("[data-calendar-item]")).toHaveCount(
        fixtures.calendarPublications.length,
      );
      await capture(page, `calendar-${captureScheme}.png`, [
        page.getByRole("region", { name: "Monthly publishing calendar" }),
        page.getByRole("button", {
          name: /Launch notes for the next OpenPost release/u,
        }),
      ]);

      await captureDetail(
        page.getByRole("region", { name: "Monthly publishing calendar" }),
        `calendar-detail-${captureScheme}.png`,
      );

      await page.goto(`/analytics?workspace=${workspace.id}`);
      await expect(page.getByRole("heading", { name: "Analytics", level: 1 })).toBeVisible();
      await expect(page.getByTestId("analytics-tile-followers")).toContainText("+157");
      const dailyViewsChart = page.getByRole("group", { name: "Views", exact: true });
      await expect(dailyViewsChart).toBeVisible();
      await expect(page.getByTestId("analytics-highlight").first()).toBeVisible();
      await capture(page, `analytics-${captureScheme}.png`, [
        page.getByTestId("analytics-tile-followers"),
        dailyViewsChart,
      ]);

      await captureDetail(dailyViewsChart, `analytics-detail-${captureScheme}.png`);
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: captureViewport.height });
        const networks = page.getByRole("region", { name: "By account", exact: true });
        await expect(networks.getByTestId("analytics-account-performance").first()).toBeVisible();
        await page.mouse.move(0, 0);
        await networks.screenshot({
          path: `.impeccable/review/dither-migration/networks-${width}-${captureScheme}.png`,
          animations: "disabled",
        });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      }
      await page.setViewportSize(captureViewport);

      await page.goto("/accounts");
      await expect(page.getByRole("heading", { name: "Connected accounts" })).toBeVisible();
      await expect(page.getByText("@rodrgds").first()).toBeVisible();
      await capture(page, `accounts-${captureScheme}.png`, [
        page.getByRole("heading", { name: "Connected accounts" }),
        page.getByRole("heading", { name: "Add an account", exact: true }),
        page.getByTestId("provider-card-x"),
      ]);

      await page.goto("/media");
      await expect(page.getByRole("heading", { name: "Media", level: 1 })).toBeVisible();
      await expect(page.getByText("command-review.png")).toBeVisible();
      await page.waitForFunction(() =>
        Array.from(document.images).every((image) => image.complete && image.naturalWidth > 0),
      );
      await capture(page, `media-${captureScheme}.png`, [
        page.getByRole("heading", { name: "Media", level: 1 }),
        page.getByText("media-library.png"),
      ]);

      await page.evaluate(() => {
        localStorage.setItem("openpost-image-editor-first-edit-v1", "1");
      });
      fixtures.enableEditorMedia();
      await page.goto(`/image-editor/new?workspace=${workspace.id}`);
      // Templates arrive after the page; the capture then waits for the rest of their previews.
      await expect(
        page.getByRole("region", { name: "Templates", exact: true }).getByRole("img").first(),
      ).toBeVisible();
      await capture(page, `image-start-${captureScheme}.png`, [
        page.getByRole("heading", { name: "Choose a format" }),
      ]);
      await page.getByText("Custom size", { exact: true }).first().click();
      await page.getByRole("spinbutton", { name: "Width" }).fill("1500");
      await page.getByRole("spinbutton", { name: "Height" }).fill("500");
      await page.getByRole("button", { name: "Create custom design" }).click();
      await expect(page).toHaveURL(/\/image-editor\/[0-9a-f-]+$/u);
      const imageEditorStage = page.getByTestId("image-editor-stage");
      await expect(imageEditorStage).toBeVisible();
      await renameDocument(page, "X Banner");
      const imageProperties = page.locator(".image-editor-inspector");
      await imageProperties.getByRole("button", { name: "Image", exact: true }).click();
      await page.getByRole("button", { name: /lisbon-tram\.png/u }).click();
      await imageProperties.getByRole("button", { name: "Fit" }).click();
      await page.getByRole("option", { name: "Stretch", exact: true }).click();
      // The pictures step aside once one is on the page.
      await page
        .getByRole("navigation", { name: "OpenPost Image Editor tools" })
        .getByRole("button", { name: "Add", exact: true })
        .click();
      await page.getByRole("button", { name: /logo\.png/u }).click();
      const logoLayer = page.getByRole("treeitem", {
        name: /logo\.png, image/iu,
      });
      await expect(logoLayer).toHaveAttribute("aria-selected", "true");
      await imageProperties.getByRole("button", { name: /^Transform\b/ }).click();
      await imageProperties.getByRole("textbox", { name: "W", exact: true }).fill("147");
      await imageProperties.getByRole("textbox", { name: "W", exact: true }).press("Tab");
      await imageProperties.getByRole("textbox", { name: "X", exact: true }).fill("676.5");
      await imageProperties.getByRole("textbox", { name: "Y", exact: true }).fill("176.5");
      await imageProperties.getByRole("textbox", { name: "Y", exact: true }).press("Tab");
      await expect(imageProperties.getByRole("textbox", { name: "W", exact: true })).toHaveValue(
        "147",
      );
      await expect(imageProperties.getByRole("textbox", { name: "H", exact: true })).toHaveValue(
        "147",
      );
      await imageProperties.getByRole("button", { name: /^Transform\b/ }).click();
      const adjustmentsButton = imageProperties.getByRole("button", {
        name: "Adjustments",
        exact: true,
      });
      await adjustmentsButton.click();
      const brightnessSlider = imageProperties.getByRole("slider", {
        name: "Brightness",
      });
      await brightnessSlider.press("End");
      await brightnessSlider.press("Tab");
      await expect(brightnessSlider).toHaveAttribute("aria-valuenow", "100");
      await brightnessSlider.scrollIntoViewIfNeeded();
      await expect(page.getByTestId("image-editor-save-indicator")).toHaveAttribute(
        "data-state",
        "saved",
        { timeout: 15_000 },
      );
      await capture(page, `image-editor-${captureScheme}.png`, [
        imageEditorStage,
        logoLayer,
        adjustmentsButton,
        brightnessSlider,
      ]);

      await captureDetail(imageEditorStage, `image-canvas-detail-${captureScheme}.png`);
      await captureDetail(
        imageProperties.locator('[data-slot="collapsible-content"] > div').filter({
          has: page.getByRole("heading", { name: "Tone", exact: true }),
        }),
        `image-controls-detail-${captureScheme}.png`,
      );

      const layersPanel = page.getByTestId("image-editor-layers");
      await expect(layersPanel).toBeVisible();
      await captureDetail(layersPanel, `image-layers-detail-${captureScheme}.png`);

      await page
        .getByTestId("image-editor-page-strip")
        .getByRole("button", { name: "Expand pages", exact: true })
        .click();
      await page.getByRole("button", { name: "Duplicate page", exact: true }).click();
      await expect(
        page.getByTestId("image-editor-page-strip").getByRole("button", { name: /^Page \d+:/ }),
      ).toHaveCount(2);
      await captureDetail(
        page.getByTestId("image-editor-page-strip"),
        `image-pages-detail-${captureScheme}.png`,
      );

      await page.getByRole("button", { name: "Export", exact: true }).click();
      const exportDialog = page.getByRole("dialog", { name: /^Export/ });
      await expect(exportDialog).toBeVisible();
      await expect(exportDialog.getByRole("img", { name: /preview$/iu }).first()).toBeVisible({
        timeout: 30_000,
      });
      await captureDetail(exportDialog, `image-export-detail-${captureScheme}.png`);
      await page.keyboard.press("Escape");

      await page
        .getByTestId("image-editor-page-strip")
        .getByRole("button", { name: /^Page 1:/ })
        .click();
      await logoLayer.click();
      // The placed logo is an image layer, so the Layer menu offers background removal.
      await page.getByRole("menuitem", { name: "Layer" }).click();
      const removeBackgroundItem = page.getByRole("menuitem", {
        name: "Remove background",
      });
      await expect(removeBackgroundItem).toBeVisible();
      await page.waitForTimeout(400);
      const layerMenu = page.getByRole("menu").filter({ has: removeBackgroundItem });
      await expect
        .poll(() => layerMenu.evaluate((menu) => getComputedStyle(menu).opacity))
        .toBe("1");
      await captureDetail(layerMenu, `image-background-removal-detail-${captureScheme}.png`);
      await page.keyboard.press("Escape");
      // Leaving the editor saves the picture that Your designs shows in the next scheme.
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(page).toHaveURL(/\/image-editor$/u);

      await installLocalVideoWorkspace(page, studySOSVideo.toString("base64"));
      await createVideoEditorProject(page, "Study SOS cut");
      await page.getByRole("button", { name: "Import media" }).click();
      const placeStudySOS = page.getByRole("button", {
        name: /Place on timeline: study-sos-demo\.mp4/u,
      });
      await expect(placeStudySOS).toBeVisible({ timeout: 30_000 });
      await placeStudySOS.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("[data-media-placement-status]")).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const timelineItems = page.locator("[data-timeline-item-id]");
      await expect(timelineItems).toHaveCount(1);
      await expect(timelineItems.first().locator("[data-filmstrip-tile]").first()).toBeVisible({
        timeout: 15_000,
      });
      await expect(timelineItems.first().locator("[data-waveform-window]")).toBeVisible({
        timeout: 15_000,
      });
      const videoInspector = page.getByRole("complementary", { name: "Inspector", exact: true });
      const programMonitor = page.locator("[data-program-monitor]");
      const programVideo = programMonitor.locator("video").first();
      await expect(programMonitor).toBeVisible();
      await expect(programVideo).toBeVisible();
      await expect
        .poll(
          () =>
            programVideo.evaluate((video) => ({
              hasFrame: video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
              width: video.videoWidth,
              height: video.videoHeight,
            })),
          { timeout: 15_000 },
        )
        .toEqual({ hasFrame: true, width: 640, height: 360 });
      await programVideo.evaluate(
        () =>
          new Promise((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          }),
      );
      const propertiesTab = videoInspector.getByRole("tab", {
        name: "Edit",
        exact: true,
      });
      await expect(propertiesTab).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("region", { name: "Background tasks", exact: true })).toBeHidden({
        timeout: 30_000,
      });
      await capture(page, `video-editor-${captureScheme}.png`, [
        programMonitor,
        timelineItems.first(),
        propertiesTab,
      ]);

      await captureDetail(programMonitor, `video-preview-detail-${captureScheme}.png`);
      await captureDetail(
        page
          .getByRole("region", { name: "Timeline", exact: true })
          .locator("xpath=ancestor::footer"),
        `video-timeline-detail-${captureScheme}.png`,
      );

      const openEditorPage = async (name: "Color page") => {
        await page
          .getByRole("tablist", { name: "Editor workspaces", exact: true })
          .getByRole("tab", { name: name.replace(" page", ""), exact: true })
          .click();
      };
      const assetTabs = page.getByRole("tablist", { name: "Assets", exact: true });

      await openEditorPage("Color page");
      const colorWorkspace = page.getByRole("region", { name: "Color workspace" });
      await expect(colorWorkspace).toBeVisible();
      await capture(page, `video-color-${captureScheme}.png`, [colorWorkspace]);

      await page
        .getByRole("tablist", { name: "Editor workspaces", exact: true })
        .getByRole("tab", { name: "Edit", exact: true })
        .click();
      await assetTabs.getByRole("tab", { name: "Effects", exact: true }).click();
      const effectsBrowser = page.getByRole("complementary", { name: "Assets", exact: true });
      await expect(
        effectsBrowser.getByRole("tablist", { name: "Effects", exact: true }),
      ).toBeVisible();
      await capture(page, `video-effects-${captureScheme}.png`, [effectsBrowser]);

      await assetTabs.getByRole("tab", { name: "Speech", exact: true }).click();
      const transcriptPanel = page.getByRole("complementary", { name: "Assets", exact: true });
      await expect(
        transcriptPanel.getByRole("button", { name: "Transcribe", exact: true }),
      ).toBeVisible();
      await capture(page, `video-transcript-${captureScheme}.png`, [transcriptPanel]);

      await page.getByRole("banner").getByRole("button", { name: "Export", exact: true }).click();
      const exportVideoDialog = page.getByRole("dialog", { name: "Export", exact: true });
      await expect(exportVideoDialog).toBeVisible();
      await capture(page, `video-export-${captureScheme}.png`, [exportVideoDialog]);
      await page.keyboard.press("Escape");

      await page.goto("/settings?tab=general");
      const settingsSections = page.getByRole("navigation", { name: "Settings sections" });
      await expect(page.getByRole("heading", { name: "General", level: 1 })).toBeVisible();
      await expect(
        settingsSections.getByRole("link", { name: "General", exact: true }),
      ).toHaveAttribute("aria-current", "page");
      if (captureScheme === "dark") {
        await capture(page, "settings-dark.png", [
          page.getByRole("heading", { name: "General", level: 1 }),
          settingsSections,
        ]);
      }

      expect(pageErrors).toEqual([]);
    });

    async function openAccounts(page: Page, token: string) {
      await mkdir(screenshotDirectory, { recursive: true });
      await authenticatePage(page, token);
      await page.addInitScript(
        (scheme) => localStorage.setItem("mode-watcher-mode", scheme),
        captureScheme,
      );
      await page.emulateMedia({ colorScheme: captureScheme, reducedMotion: "reduce" });
      await page.goto("/accounts");
      await page.addStyleTag({
        content:
          "*, *::before, *::after { animation: none !important; transition: none !important; }",
      });
    }

    test(`captures Zernio setup in ${captureScheme} mode`, async ({ page, request }) => {
      const email = `setup-${randomUUID()}@example.com`;
      const admin = await registerUser(request, email);
      execute(`UPDATE users SET is_admin = TRUE WHERE email = '${email}'`);
      await createWorkspace(request, admin.token, "Studio");
      await openAccounts(page, admin.token);
      await page.getByRole("button", { name: "Set up Zernio" }).click();
      const dialog = page.getByRole("dialog");
      for (const name of ["Facebook", "Instagram", "Threads"]) {
        await dialog.getByRole("checkbox", { name, exact: true }).click();
      }
      await page.mouse.move(0, 0);
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await captureDetail(dialog, `setup-zernio-${captureScheme}.png`, 10);
    });

    test(`captures Instagram connection choices in ${captureScheme} mode`, async ({ page }) => {
      await page.route("**/api/v1/accounts/providers*", (route) =>
        route.fulfill({
          json: [
            {
              platform: "instagram",
              display_name: "Instagram",
              auth_mode: "oauth",
              configured: true,
              status: "available",
              configured_connection_modes: ["instagram_login", "oauth"],
              zernio_available: true,
              readiness: connectionReadiness("healthy", true),
            },
          ],
        }),
      );
      await openAccounts(page, auth.token);
      await page
        .getByTestId("provider-card-instagram")
        .getByRole("button", { name: "Connect Instagram", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Connect Instagram" });
      await expect(dialog.getByRole("button", { name: /Continue with Zernio/ })).toBeVisible();
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await captureDetail(dialog, `connect-instagram-${captureScheme}.png`, 10);
    });

    test(`captures integration setup in ${captureScheme} mode`, async ({ page }) => {
      await mkdir(screenshotDirectory, { recursive: true });
      await authenticatePage(page, auth.token);
      await page.addInitScript((scheme) => {
        localStorage.setItem("mode-watcher-mode", scheme);
      }, captureScheme);
      await page.emulateMedia({ colorScheme: captureScheme, reducedMotion: "reduce" });
      await page.route("**/api/v1/accounts/providers*", (route) =>
        route.fulfill({
          json: [
            ...providerFixtures.filter(({ platform }) =>
              ["bluesky", "mastodon", "pixelfed", "peertube", "lemmy", "piefed"].includes(platform),
            ),
            ...[
              { platform: "discord", display_name: "Discord", auth_mode: "webhook" },
              { platform: "telegram", display_name: "Telegram", auth_mode: "bot" },
            ].map((provider) => ({
              ...provider,
              configured: true,
              status: "available",
              readiness: connectionReadiness("healthy", true),
            })),
          ],
        }),
      );
      await page.goto("/accounts");
      await expect(page.getByRole("heading", { name: "Add an account" })).toBeVisible();
      await page.addStyleTag({
        content: `*, *::before, *::after { animation: none !important; transition: none !important; }`,
      });
      await page.evaluate(async () => {
        await document.fonts.ready;
      });

      for (const provider of [
        "bluesky",
        "mastodon",
        "pixelfed",
        "peertube",
        "lemmy",
        "piefed",
        "discord",
        "telegram",
      ]) {
        await page.getByTestId(`provider-card-${provider}`).getByRole("button").click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        if (provider === "mastodon" || provider === "pixelfed") {
          await dialog.getByRole("textbox", { name: "Server address" }).fill(`${provider}.social`);
        }
        if (provider === "bluesky") await dialog.locator("#bluesky-handle").fill("you.bsky.social");
        if (provider === "peertube" || provider === "lemmy" || provider === "piefed") {
          await dialog.locator("#fediverse-instance").fill("https://fedi.example");
          await dialog.locator("#fediverse-username").fill("rodrigo");
          await dialog.locator("#fediverse-password").fill("example-password");
        }
        if (provider === "telegram")
          await dialog.locator("#telegram-chat-id").fill("-1001234567890");
        await captureDetail(dialog, `connect-${provider}-${captureScheme}.png`);
        await page.keyboard.press("Escape");
        await expect(dialog).not.toBeVisible();
      }
    });
  }
});

// A client workspace for the agency captures: one person per role, real
// invitations, and drafts an editor sends to the client for approval.
const studioTeam = [
  { key: "admin", name: "Sofia Almeida", email: "sofia@example.com", role: "admin" },
  { key: "editor", name: "Inês Moreira", email: "ines@example.com", role: "editor" },
  { key: "client", name: "Marta Lopes", email: "marta@example.com", role: "approver" },
  { key: "viewer", name: "Tomás Reis", email: "tomas@example.com", role: "viewer" },
] as const;
const studioAvatarPath = "/capture-fixtures/tejo-clay-studio.webp";
const seedFile = fileURLToPath(
  new URL(
    `file://${tmpdir()}/openpost-client-workspace-capture-${process.env.OPENPOST_APP_E2E_PORT ?? 18180}.json`,
  ),
);
const studioPhoto = fileURLToPath(
  new URL("../../assets/marketing/studio-cup.webp", import.meta.url),
);

test.describe("client workspace capture", () => {
  test.use({ serviceWorkers: "block" });
  test.setTimeout(120_000);
  // Seeded people have fixed addresses, so a retry cannot register them again.
  test.describe.configure({ retries: 0 });

  const tokens = {} as Record<(typeof studioTeam)[number]["key"], string>;
  let workspaceID = "";

  test.beforeAll(async ({ request }) => {
    // A failed capture restarts the worker; reuse this run's workspace instead of registering again.
    const seeded = await readFile(seedFile, "utf8").then(
      (text) => JSON.parse(text) as { tokens: typeof tokens; workspaceID: string },
      () => undefined,
    );
    if (seeded) {
      const workspaces = await request.get("/api/v1/workspaces", {
        headers: { Authorization: `Bearer ${seeded.tokens.admin}` },
      });
      if (workspaces.ok() && (await workspaces.text()).includes(seeded.workspaceID)) {
        Object.assign(tokens, seeded.tokens);
        workspaceID = seeded.workspaceID;
        return;
      }
    }
    for (const person of studioTeam) {
      tokens[person.key] = (await registerUser(request, person.email)).token;
      const profile = await request.patch("/api/v1/auth/profile", {
        headers: { Authorization: `Bearer ${tokens[person.key]}` },
        data: { display_name: person.name },
      });
      expect(profile.ok(), await profile.text()).toBeTruthy();
    }
    const admin = { Authorization: `Bearer ${tokens.admin}` };
    workspaceID = (
      (await createWorkspace(request, tokens.admin, "Tejo Clay Studio")) as { id: string }
    ).id;
    for (const person of studioTeam.filter(({ role }) => role !== "admin")) {
      const invitation = await request.post(`/api/v1/workspaces/${workspaceID}/invitations`, {
        headers: admin,
        data: { email: person.email, role: person.role },
      });
      expect(invitation.ok(), await invitation.text()).toBeTruthy();
      const token = new URL((await invitation.json()).accept_url).searchParams.get("token");
      const accepted = await request.post("/api/v1/workspace-invitations/accept", {
        headers: { Authorization: `Bearer ${tokens[person.key]}` },
        data: { token },
      });
      expect(accepted.ok(), await accepted.text()).toBeTruthy();
    }

    // Connected accounts need provider OAuth, so the fixture inserts them directly.
    const accounts = [
      { id: randomUUID(), platform: "instagram", username: "tejoclaystudio" },
      { id: randomUUID(), platform: "facebook", username: "Tejo Clay Studio" },
    ];
    execute(
      accounts
        .map(
          (account) =>
            `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,account_avatar_url,access_token_encrypted,is_active) VALUES ('${account.id}','${workspaceID}','studio-${account.platform}','${account.platform}','${account.id}','${account.username}','${studioAvatarPath}','\\x00',true);`,
        )
        .join(" "),
    );

    const editor = { Authorization: `Bearer ${tokens.editor}` };
    const upload = await request.post("/api/v1/media/upload", {
      headers: editor,
      multipart: {
        workspace_id: workspaceID,
        source: "upload",
        asset_kind: "library",
        retention_class: "library",
        file: {
          name: "celadon-cups.webp",
          mimeType: "image/webp",
          buffer: await readFile(studioPhoto),
        },
      },
    });
    expect(upload.ok(), await upload.text()).toBeTruthy();
    const photoID = ((await upload.json()) as { id: string }).id;

    const drafts = [
      {
        title: "Celadon cups are out of the kiln",
        text: "The celadon cups are out of the kiln. Twelve of them, each glaze a little different. On the shop shelf from Friday, or reserve one by message.",
        accounts: [accounts[0].id],
        media: [photoID],
      },
      {
        title: "Two seats left in Saturday's wheel class",
        text: "Two seats left in Saturday's wheel class. Two hours at the wheel, clay and firing included, no experience needed. Book through the link in our profile.",
        accounts: [accounts[0].id],
        media: [],
      },
      {
        title: "Closed Monday for a kiln repair",
        text: "The studio is closed on Monday for a kiln repair. Orders placed over the weekend ship on Tuesday morning. Thank you for your patience.",
        accounts: [accounts[1].id],
        media: [],
      },
    ];
    const publications: { id: string; expected_revision: number }[] = [];
    for (const draft of drafts) {
      const created = await request.post("/api/v1/publications", {
        headers: editor,
        data: {
          workspace_id: workspaceID,
          title: draft.title,
          content_profile: "short_text",
          source_text: draft.text,
          social_account_ids: draft.accounts,
          media: draft.media.map((mediaID) => ({ media_id: mediaID })),
        },
      });
      expect(created.ok(), await created.text()).toBeTruthy();
      const publication = (await created.json()) as { id: string; revision: number };
      publications.push({ id: publication.id, expected_revision: publication.revision });
    }
    // One request per post keeps the inbox order (oldest first) and gives each its own note.
    const notes = [
      "Photo is from Tuesday's firing. Happy to swap it for the close-up if you prefer.",
      "For Thursday, so the last seats go before the weekend.",
      "Only if the kiln repair is confirmed for Monday.",
    ];
    const reviewerID = await userID(request, tokens.client);
    for (const [index, publication] of publications.entries()) {
      const sent = await request.post("/api/v1/publication-reviews", {
        headers: editor,
        data: {
          workspace_id: workspaceID,
          reviewer_id: reviewerID,
          note: notes[index],
          publications: [publication],
        },
      });
      expect(sent.ok(), await sent.text()).toBeTruthy();
    }

    await writeFile(seedFile, JSON.stringify({ tokens, workspaceID }));
  });

  test.skip(
    !captureEnabled,
    "Run bun run capture:product-screenshots to update canonical product images.",
  );

  test.use({
    actionTimeout: 15_000,
    viewport: captureViewport,
    deviceScaleFactor: 2,
    locale: "en-US",
    timezoneId: "Europe/Lisbon",
  });

  async function openAs(page: Page, token: string, scheme: "dark" | "light") {
    await mkdir(screenshotDirectory, { recursive: true });
    await authenticatePage(page, token);
    await page.addInitScript((value) => {
      localStorage.setItem("mode-watcher-mode", value);
    }, scheme);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    // Lazy images below the fold never load, and capture() waits for every laid-out image.
    await page.addInitScript(() => {
      new MutationObserver(() => {
        for (const image of document.querySelectorAll<HTMLImageElement>("img[loading=lazy]"))
          image.loading = "eager";
      }).observe(document, { childList: true, subtree: true });
    });
    const avatar = await readFile(studioPhoto);
    await page.route(`**${studioAvatarPath}`, (route) =>
      route.fulfill({ contentType: "image/webp", body: avatar }),
    );
  }

  for (const captureScheme of ["dark", "light"] as const) {
    test(`captures the client review inbox in ${captureScheme} mode`, async ({ page }) => {
      await openAs(page, tokens.client, captureScheme);
      await page.goto(`/review?workspace_id=${workspaceID}`);
      const reviews = page.getByRole("main").getByRole("listitem").filter({
        hasText: "Sent by Inês Moreira",
      });
      await expect(reviews).toHaveCount(3);
      await expect(reviews.first()).toContainText("celadon cups");
      await expect(reviews.first().locator("img").first()).toBeVisible();
      await capture(page, `review-inbox-${captureScheme}.png`, [
        page.getByRole("heading", { level: 1 }),
        reviews.first(),
      ]);
    });

    test(`captures team members in ${captureScheme} mode`, async ({ page }) => {
      await openAs(page, tokens.admin, captureScheme);
      await page.goto(`/settings?tab=members&workspace=${workspaceID}`);
      const members = page.getByTestId("team-members-list").getByRole("listitem");
      await expect(members).toHaveCount(4);
      await expect(members.filter({ hasText: "Marta Lopes" })).toHaveCount(1);
      await page.mouse.move(0, 0);
      await capture(page, `team-${captureScheme}.png`, [page.getByTestId("team-members-list")]);
    });
  }
});

// Ideas and Inbox read stored builds and collected comments, so the fixture
// writes them directly: no AI provider or social network is involved.
test.describe("ideas and inbox capture", () => {
  test.use({ serviceWorkers: "block" });
  test.setTimeout(120_000);

  let token = "";
  let workspaceID = "";
  let buildID = "";

  test.beforeAll(async ({ request }) => {
    const email = `sofia-${randomUUID().slice(0, 8)}@example.com`;
    token = (await registerUser(request, email)).token;
    const headers = { Authorization: `Bearer ${token}` };
    const profile = await request.patch("/api/v1/auth/profile", {
      headers,
      data: { display_name: "Sofia Almeida" },
    });
    expect(profile.ok(), await profile.text()).toBeTruthy();
    workspaceID = ((await createWorkspace(request, token, "Tejo Clay Studio")) as { id: string })
      .id;
    const sql = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const accounts = {
      instagram: { id: randomUUID(), username: "tejoclaystudio" },
      facebook: { id: randomUUID(), username: "Tejo Clay Studio" },
      linkedin: { id: randomUUID(), username: "Tejo Clay Studio" },
    };
    execute(
      Object.entries(accounts)
        .map(
          ([platform, account]) =>
            `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,account_avatar_url,access_token_encrypted,is_active) VALUES (${sql(account.id)},${sql(workspaceID)},${sql(`studio-${platform}`)},${sql(platform)},${sql(account.id)},${sql(account.username)},${sql(studioAvatarPath)},'\\x00',true);
             INSERT INTO account_features (social_account_id,workspace_id,feature,enabled,decided_at) VALUES (${sql(account.id)},${sql(workspaceID)},'engagement',true,CURRENT_TIMESTAMP);`,
        )
        .join("\n"),
    );

    // A finished build with four alternatives, as Ideas shows it after generation.
    buildID = randomUUID();
    const now = new Date().toISOString();
    const idea =
      "Our celadon cups came out of the kiln this week. Twelve cups, each glaze a little different, on the shop shelf from Friday.";
    const destinations = [
      { platform: "linkedin", profile: "linkedin.post", limit: 3000 },
      { platform: "facebook", profile: "facebook.page", limit: 63206 },
    ] as const;
    const media = { treatment: "none", role: "none", brief: "Text is sufficient." };
    const direction = {
      canonical_text: idea,
      factual_kernel: [idea],
      thesis: "Small batches make every cup different.",
      outcome: "visits",
      audience: "People who buy handmade ceramics",
      angle: "The kiln opening",
      route: "thesis_led",
      claims: [],
      media,
      destinations: destinations.map(({ platform }) => ({
        account_id: accounts[platform].id,
        include: true,
        reason: "Selected by the author.",
      })),
    };
    const drafts = [
      {
        label: "The kiln opening",
        linkedin:
          "We opened the kiln on Tuesday morning and counted twelve celadon cups.\n\nSame clay, same glaze, same firing. Still, no two came out alike: some pooled pale green at the foot, some went almost grey at the rim.\n\nThey go on the shop shelf on Friday.",
        facebook:
          "Fresh out of the kiln: twelve celadon cups, each glaze a little different. On the shop shelf from Friday, or message us to reserve one.",
      },
      {
        label: "Why no two match",
        linkedin:
          "Celadon is a glaze that refuses to repeat itself. Iron in the glaze, the thickness of each dip and where a cup sits in the kiln all change the colour.\n\nThat is why our new batch of twelve has twelve different greens.",
        facebook:
          "Why does every celadon cup look different? Iron, glaze thickness and kiln position. This week's batch has twelve greens. Come and pick yours on Friday.",
      },
      {
        label: "Reserve before Friday",
        linkedin:
          "Twelve new celadon cups, one of each. When they are gone, they are gone.\n\nThe shop opens on Friday at 10:00. If you want first pick, send us a message and we will set one aside.",
        facebook:
          "Twelve celadon cups, one of each. Message us before Friday to reserve yours, or come to the shop when we open at 10:00.",
      },
      {
        label: "Behind the batch",
        linkedin:
          "Three weeks from wet clay to the shop shelf: throwing, trimming, bisque firing, glazing and a final firing at 1,280 °C.\n\nThe result is twelve celadon cups, ready on Friday.",
        facebook:
          "Three weeks, two firings and one very patient kiln. Our new celadon cups are ready for the shelf on Friday.",
      },
    ];
    const options = drafts.map((draft, index) => ({
      id: `option-${index + 1}`,
      label: draft.label,
      canonical_text: draft.linkedin,
      direction,
      destinations: destinations.map(({ platform, profile }) => ({
        account_id: accounts[platform].id,
        platform,
        objective: "visits",
        archetype: "principle",
        output_profile: profile,
        preview: draft.label,
        segments: [{ body: draft[platform] }],
        media,
        claims: [],
        warnings: [],
        follow_up_notes: [],
      })),
      skipped: [],
      review_flags: [],
    }));
    const input = {
      idea,
      option_count: 4,
      direction: {},
      destination_policy: "require_all",
      destinations: destinations.map(({ platform, profile, limit }) => ({
        account_id: accounts[platform].id,
        platform,
        label: accounts[platform].username,
        voice: { definition: {} },
        allowed_output_profiles: [
          {
            key: profile,
            text_limit: limit,
            max_segments: 1,
            media_max_count: 4,
            allowed_mimes: ["image/*"],
          },
        ],
      })),
    };
    const result = {
      canonical_text: "",
      sources: [],
      direction,
      destinations: [],
      options,
      skipped: [],
      review_flags: [],
    };
    execute(`
      INSERT INTO publication_builds (id,workspace_id,created_by_id,state,phase,revision,idempotency_key,request_fingerprint,authority_json,request_json,result_json,created_at,updated_at)
        VALUES (${sql(buildID)},${sql(workspaceID)},(SELECT id FROM users WHERE email=${sql(email)}),'ready','ready',1,${sql(buildID)},'fixture',
          jsonb_build_object('UserID',(SELECT id FROM users WHERE email=${sql(email)}),'WorkspaceID',${sql(workspaceID)},'AssuredAt',${sql(now)}),
          ${sql(JSON.stringify({ input }))},${sql(JSON.stringify(result))},${sql(now)},${sql(now)});
    `);

    // Published posts with the comments the inbox collected on them.
    const posts = [
      {
        platform: "instagram",
        text: "The celadon cups are out of the kiln. Twelve of them, each glaze a little different.",
        comments: [
          {
            name: "Clara Nunes",
            handle: "clara.example.com",
            body: "The one on the far left is exactly the green I have been looking for. Can I reserve it?",
            minutes: 6,
          },
          {
            name: "Rui Fonseca",
            handle: "rui.example.com",
            body: "Are these dishwasher safe?",
            minutes: 18,
          },
        ],
      },
      {
        platform: "facebook",
        text: "Two seats left in Saturday's wheel class. Clay and firing included, no experience needed.",
        comments: [
          {
            name: "Beatriz Costa",
            handle: "beatriz.example.com",
            body: "Booked both seats for my sister and me. Do we need to bring an apron?",
            minutes: 42,
          },
          {
            name: "Daniel Pereira",
            handle: "daniel.example.com",
            body: "Will there be another class next month? This Saturday does not work for us.",
            minutes: 95,
          },
        ],
      },
      {
        platform: "linkedin",
        text: "Three weeks from wet clay to the shop shelf: how a small batch of cups is made.",
        comments: [
          {
            name: "Helena Martins",
            handle: "helena.example.com",
            body: "Lovely to see the whole process. We would like to talk about a custom order for our restaurant.",
            minutes: 180,
          },
        ],
      },
    ] as const;
    const statements: string[] = [];
    for (const post of posts) {
      const account = accounts[post.platform];
      const created = await request.post("/api/v1/publications", {
        headers,
        data: {
          workspace_id: workspaceID,
          title: post.text,
          content_profile: "short_text",
          source_text: post.text,
          social_account_ids: [account.id],
          media: [],
        },
      });
      expect(created.ok(), await created.text()).toBeTruthy();
      const publicationID = ((await created.json()) as { id: string }).id;
      const renditionID = randomUUID();
      const postRemoteID = randomUUID();
      statements.push(
        `INSERT INTO renditions (id,publication_id,social_account_id,target_key,platform,profile,status) VALUES (${sql(renditionID)},${sql(publicationID)},${sql(account.id)},'post-capture',${sql(post.platform)},'short_text','published');`,
      );
      for (const comment of post.comments) {
        const commentID = randomUUID();
        statements.push(
          `INSERT INTO engagement_items (id,workspace_id,rendition_id,social_account_id,platform,remote_id,conversation_remote_id,kind,subject_json,author_name,author_handle,author_avatar_url,body,is_ours,can_reply,can_like,read_at,remote_created_at,last_seen_at) VALUES (${sql(commentID)},${sql(workspaceID)},${sql(renditionID)},${sql(account.id)},${sql(post.platform)},${sql(commentID)},${sql(postRemoteID)},'comment',${sql(JSON.stringify({ kind: "post", remote_id: postRemoteID }))},${sql(comment.name)},${sql(comment.handle)},'',${sql(comment.body)},false,true,true,NULL,CURRENT_TIMESTAMP - interval '${comment.minutes} minutes',CURRENT_TIMESTAMP);`,
        );
      }
    }
    execute(statements.join("\n"));
  });

  test.skip(
    !captureEnabled,
    "Run bun run capture:product-screenshots to update canonical product images.",
  );

  test.use({
    actionTimeout: 15_000,
    viewport: captureViewport,
    deviceScaleFactor: 2,
    locale: "en-US",
    timezoneId: "Europe/Lisbon",
  });

  async function open(page: Page, scheme: "dark" | "light") {
    await mkdir(screenshotDirectory, { recursive: true });
    await authenticatePage(page, token);
    await page.addInitScript((value) => {
      localStorage.setItem("mode-watcher-mode", value);
    }, scheme);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const avatar = await readFile(studioPhoto);
    await page.route(`**${studioAvatarPath}`, (route) =>
      route.fulfill({ contentType: "image/webp", body: avatar }),
    );
    // Collection writes reach providers; the capture shows what is already stored.
    await page.route("**/api/v1/engagement/refresh", (route) =>
      route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
    );
  }

  for (const captureScheme of ["dark", "light"] as const) {
    test(`captures ideas in ${captureScheme} mode`, async ({ page }) => {
      await open(page, captureScheme);
      await page.goto(`/ideas?build=${buildID}&workspace_id=${workspaceID}`);
      const choices = page.getByRole("button", { name: "Use this post", exact: true });
      await expect(choices).toHaveCount(4);
      await page.mouse.move(0, 0);
      await capture(page, `ideas-${captureScheme}.png`, [
        page.getByRole("heading", { level: 1 }),
        choices.first(),
      ]);
    });

    test(`captures the inbox in ${captureScheme} mode`, async ({ page }) => {
      await open(page, captureScheme);
      await page.goto(`/inbox/engagement?workspace_id=${workspaceID}`);
      const threads = page.locator("[data-inbox-row]");
      await expect(threads.first()).toBeVisible();
      await expect(page.getByTestId("inbox-post-context")).toBeVisible();
      await expect(page.getByText("Clara Nunes").first()).toBeVisible();
      await page.mouse.move(0, 0);
      await capture(page, `inbox-${captureScheme}.png`, [
        page.getByRole("heading", { level: 1 }),
        threads.first(),
      ]);
    });
  }
});

async function userID(request: APIRequestContext, token: string): Promise<string> {
  const me = await request.get("/api/v1/auth/me", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(me.ok(), await me.text()).toBeTruthy();
  const body = (await me.json()) as { id?: string; user?: { id: string } };
  const id = body.id ?? body.user?.id;
  if (!id) throw new Error("The current user has no ID");
  return id;
}

async function captureDetail(element: Locator, filename: string, contextPadding = 20) {
  await element.scrollIntoViewIfNeeded();
  const page = element.page();
  const bounds = await element.boundingBox();
  const viewport = page.viewportSize();
  if (!bounds || !viewport) throw new Error(`Cannot frame product detail: ${filename}`);
  // Retain neighboring app surface so crops do not end at a control's edge.
  const x = Math.max(0, bounds.x - contextPadding);
  const y = Math.max(0, bounds.y - contextPadding);
  await page.screenshot({
    path: join(screenshotDirectory, filename),
    clip: {
      x,
      y,
      width: Math.min(viewport.width, bounds.x + bounds.width + contextPadding) - x,
      height: Math.min(viewport.height, bounds.y + bounds.height + contextPadding) - y,
    },
    animations: "disabled",
    caret: "hide",
    scale: "device",
  });
}

async function capture(page: Page, filename: string, landmarks: Locator[]) {
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
      }
    `,
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // Lazy images that are not laid out (hidden or zero-sized) never load.
  await page.waitForFunction(() =>
    Array.from(document.images)
      .filter((image) => image.loading !== "lazy" || image.getBoundingClientRect().width > 0)
      .every((image) => image.complete && image.naturalWidth > 0),
  );
  // Previews drawn in the browser stand behind a placeholder until they are ready.
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('[data-slot="skeleton"]')).some((placeholder) => {
        const box = placeholder.getBoundingClientRect();
        return box.width > 0 && box.bottom > 0 && box.top < window.innerHeight;
      }),
  );
  await expect(
    page.getByRole("region", { name: /Notifications/u }).getByRole("listitem"),
  ).toHaveCount(0);
  await assertCaptureViewport(page);
  for (const landmark of landmarks) await expect(landmark).toBeInViewport();
  await page.screenshot({
    path: join(screenshotDirectory, filename),
    animations: "disabled",
    caret: "hide",
    fullPage: false,
    scale: "device",
  });
}

async function frameReadmeHero(page: Page, scheme: "light" | "dark") {
  const rawScreenshot = await readFile(join(screenshotDirectory, `main-${scheme}.png`));
  const phone = await readFile(
    new URL(`../../assets/screenshots/mobile-preview-${scheme}.png`, import.meta.url),
  );
  await page.setViewportSize(captureViewport);
  await page.setContent(`
    <!doctype html>
    <style>
      html, body { margin: 0; overflow: hidden; background: transparent; }
      img { position: absolute; height: auto; }
      .desktop {
        width: 1200px; top: 40px; left: 48px; border-radius: 12px;
        outline: 1px solid rgba(120, 120, 120, .25);
        box-shadow: 0 16px 32px rgb(0 0 0 / 23%), 0 3px 8px rgb(0 0 0 / 12%);
      }
      .phone {
        width: 264px; bottom: 56px; right: 42px; border-radius: 38px;
        box-shadow: 0 10px 24px rgb(0 0 0 / 18%), 0 2px 6px rgb(0 0 0 / 10%);
      }
    </style>
    <img class="desktop" alt="" src="data:image/png;base64,${rawScreenshot.toString("base64")}">
    <img class="phone" alt="" src="data:image/png;base64,${phone.toString("base64")}">
  `);
  await page.screenshot({
    path: join(screenshotDirectory, `readme-hero-${scheme}.png`),
    animations: "disabled",
    caret: "hide",
    fullPage: false,
    omitBackground: true,
    scale: "device",
  });
}
