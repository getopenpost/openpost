import { randomUUID } from "node:crypto";
import { execute } from "./database";
import sharp from "sharp";
import { expect, test, type Page, type APIRequestContext } from "@playwright/test";
import {
  authenticatePage,
  composerDestinations,
  createWorkspace,
  registerUser,
  openComposerPlatformSettings,
  createPublication,
} from "./helpers";
import { readFile } from "node:fs/promises";
import { type components } from "@openpost/api-contract";

test.describe("account media", () => {
  test("TikTok via Zernio explains the media requirement before showing audience and consent", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `tiktok-video-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Studio");
    const id = randomUUID();
    const connection = randomUUID();
    execute(`
      INSERT INTO publishing_connections (id,workspace_id,backend,backend_user_id,backend_workspace_id,profile_id)
        VALUES ('${connection}','${workspace.id}','zernio','owner','studio','${connection}');
      INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active,
        publishing_connection_id,publishing_backend,backend_account_id,backend_profile_id)
        VALUES ('${id}','${workspace.id}','studio','tiktok','${id}','studio','',true,
          '${connection}','zernio','${id}','${connection}');
    `);
    await authenticatePage(page, auth.token);
    await page.goto("/");
    await page.getByTestId("composer-account-control").click();
    await page.getByRole("checkbox", { name: /studio, TikTok/ }).check();
    await page.keyboard.press("Escape");
    await page.locator(`#composer-destination-${id}`).click();
    await openComposerPlatformSettings(page);
    const settings = page.getByRole("dialog", { name: "TikTok settings" });
    await expect(settings).toContainText("Needs media");
    await settings.getByRole("button", { name: "Add media" }).click();
    await page
      .getByRole("dialog")
      .locator('input[type="file"]')
      .setInputFiles("tests/app/fixtures/product-screenshots/study-sos-demo.mp4");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await openComposerPlatformSettings(page);
    // The fixture has no Zernio credential. A failed lookup must not expose
    // the catalogue's audiences. Simulate a public-only creator on retry, and only then: the
    // composer also refreshes capabilities on its own shortly after new media arrives.
    await expect(settings).toContainText("Couldn’t load TikTok audiences.");
    await expect(settings.getByRole("button", { name: "Who can view this post" })).toHaveCount(0);
    await page.evaluate(() =>
      document.addEventListener("click", () => (document.body.dataset.retried = "true"), {
        capture: true,
        once: true,
      }),
    );
    await page.route("**/api/v1/capabilities/resolve", async (route) => {
      if (!(await page.evaluate(() => document.body.dataset.retried))) return route.continue();
      const response = await route.fetch();
      const data: components["schemas"]["ResolveCapabilitiesOutputBody"] = await response.json();
      const account = data.accounts?.find((item) => item.account_id === id);
      if (account) {
        delete account.unavailable_reason;
        for (const field of [
          ...(account.settings ?? []),
          ...(account.setting_groups ?? []).flatMap((group) => group.settings ?? []),
        ]) {
          if (field.key !== "privacy_level") continue;
          delete field.unavailable_reason;
          field.options = ["PUBLIC_TO_EVERYONE"];
        }
      }
      await route.fulfill({ response, json: data });
    });
    await settings.getByRole("button", { name: "Try again" }).click();
    const audience = settings.getByRole("button", {
      name: "Who can view this post",
    });
    await expect(audience).toContainText("Choose one");
    await audience.click();
    await expect(page.getByRole("option")).toHaveText(["Everyone"]);
    await page.keyboard.press("Escape");
    await expect(
      settings.getByRole("checkbox", { name: /I previewed this post/ }),
    ).not.toBeChecked();
    await expect(settings.getByRole("checkbox", { name: /I agree to publish/ })).not.toBeChecked();
    await expect(settings).not.toContainText("Needs media");
  });

  test("a portrait opens uncropped and returns from the editor in its original slot", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `portrait-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Photo edits");
    const headers = { Authorization: `Bearer ${auth.token}` };
    const buffer = await sharp({
      create: { width: 360, height: 720, channels: 3, background: "#346556" },
    })
      .png()
      .toBuffer();
    const upload = await request.post("/api/v1/media/upload", {
      headers,
      multipart: {
        workspace_id: workspace.id,
        file: { name: "portrait.png", mimeType: "image/png", buffer },
      },
    });
    expect(upload.ok(), await upload.text()).toBe(true);
    const { id } = await upload.json();
    const body = "Portrait";
    const publication = await createPublication(request, auth.token, workspace.id, body, {
      contentProfile: "image_post",
      segments: [{ body, media: [{ media_id: id, alt_text: "Green poster" }] }],
    });
    await authenticatePage(page, auth.token);
    await page.goto(`/publications/${publication.id}?workspace_id=${workspace.id}`);
    const tile = page.locator("[data-composer-media-id]");
    const photo = tile.getByRole("img", { name: "Green poster" });
    await expect(photo).toBeVisible();
    await expect
      .poll(() => photo.evaluate((img) => img.clientWidth / img.clientHeight))
      .toBeCloseTo(0.5, 2);
    await photo.click();
    const viewer = page.getByRole("dialog", { name: "Image preview" });
    await expect(viewer.getByRole("img", { name: "Green poster" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(tile.getByRole("button", { name: "Image preview" })).toBeFocused();
    await tile.getByRole("button", { name: "Edit image" }).click();
    await expect(page.getByRole("application", { name: "Design canvas" })).toBeVisible();
    await page.getByRole("banner").getByRole("button", { name: "Replace image" }).click();
    const exportDialog = page.getByRole("dialog", { name: "Export design" });
    await expect(exportDialog.getByRole("img", { name: "Page 1 preview" })).toBeVisible();
    await exportDialog.getByRole("button", { name: "Replace image", exact: true }).click();
    await expect(photo).toBeVisible();
    await expect
      .poll(async () => {
        const response = await request.get(`/api/v1/publications/${publication.id}`, { headers });
        return (await response.json()).segments[0].media;
      })
      .toEqual([
        expect.objectContaining({
          id: expect.not.stringMatching(new RegExp(id)),
          alt_text: "Green poster",
          width: 360,
          height: 720,
        }),
      ]);
  });

  test("account media controls preserve shared attachments and survive reload", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 1000 });
    const errors: string[] = [];
    // A failed automatic fit must keep the original editable and savable. The
    // composer tries a lossless optimization first and then a resize, so both fail.
    let preparationAttempts = 0;
    for (const endpoint of ["optimize-image", "prepare-image"])
      await page.route(`**/api/v1/media/*/${endpoint}`, (route) => {
        preparationAttempts++;
        return route.fulfill({
          status: 503,
          json: { detail: "Optimizer temporarily unavailable" },
        });
      });
    page.on("pageerror", (error) => errors.push(error.message));
    const auth = await registerUser(request, `account-media-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Account media");
    const headers = { Authorization: `Bearer ${auth.token}` };
    const accounts = [
      { id: randomUUID(), platform: "bluesky", username: "mediasky" },
      { id: randomUUID(), platform: "linkedin", username: "Media person" },
    ];
    for (const account of accounts)
      execute(
        `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${account.id}','${workspace.id}','media-${account.id}','${account.platform}','${account.id}','${account.username}','\\x00',true);`,
      );
    const media = [];
    for (const [index, color] of ["#b74c05", "#376e63", "#4469a4"].entries()) {
      const encoded = await sharp({
        create: { width: 640, height: 360, channels: 3, background: color },
      })
        .png()
        .toBuffer();
      // Padding preserves valid PNG pixels while exercising the real byte-limit warning.
      const buffer =
        index === 0 ? Buffer.concat([encoded, Buffer.alloc(4_203_031 - encoded.length)]) : encoded;
      const response = await request.post("/api/v1/media/upload", {
        headers,
        multipart: {
          workspace_id: workspace.id,
          alt_text: index === 2 ? "Library blue photo" : "",
          file: { name: `account-photo-${index}.png`, mimeType: "image/png", buffer },
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      media.push(await response.json());
    }
    const firstBody = "Shared first";
    const publication = await createPublication(request, auth.token, workspace.id, firstBody, {
      title: "Account media regression",
      contentProfile: "thread",
      segments: [
        {
          body: firstBody,
          media: [{ media_id: media[0].id, alt_text: "Shared orange photo" }],
        },
        {
          body: "Shared second",
          media: [{ media_id: media[1].id, alt_text: "Shared green photo" }],
        },
      ],
      renditions: accounts.map((account) => ({ social_account_id: account.id })),
    });
    const read = async () =>
      await (await request.get(`/api/v1/publications/${publication.id}`, { headers })).json();
    const tab = (index: number) => page.locator(`#composer-destination-${accounts[index].id}`);
    await authenticatePage(page, auth.token);
    await page.goto(`/publications/${publication.id}?workspace_id=${workspace.id}`);
    await page.getByTestId("composer-validation-control").click();
    await expect(
      page.getByText(
        "Image is 4.2 MB; the maximum is 2 MB. Resize or replace it for this account.",
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    await page
      .getByText("Image is 4.2 MB; the maximum is 2 MB. Resize or replace it for this account.", {
        exact: true,
      })
      .scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: /Edit:.*Image is 4.2 MB/ }).click();
    const preview = page.getByTestId("composer-account-preview");
    const orange = () => preview.locator(`[data-composer-media-id="${media[0].id}"]`);
    await expect(
      page
        .getByTestId("composer-media-editor")
        .locator(`[data-composer-media-id="${media[0].id}"]`),
    ).toBeFocused();
    await page.getByRole("button", { name: "Edit media", exact: true }).click();
    await expect(orange().getByRole("button", { name: "Remove media", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add media", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Shared content", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Editing inherited media creates a media override, without detaching text.
    await orange().getByRole("button", { name: "Alt text", exact: true }).click();
    await orange()
      .getByRole("textbox", { name: "Alt text", exact: true })
      .fill("Bluesky orange photo");
    await orange().getByRole("button", { name: "Done", exact: true }).click();
    await expect
      .poll(async () => {
        const detail = await read();
        const sky = detail.renditions.find(
          (r: { social_account_id: string }) => r.social_account_id === accounts[0].id,
        );
        return {
          // The first read can still inherit media while the override saves.
          alt: sky.segments[0].media?.[0]?.alt_text,
          inherited: sky.segments[0].media_inherited,
          body: sky.segments[0].body_override,
          shared: detail.segments[0].media[0].alt_text,
        };
      })
      .toEqual({
        alt: "Bluesky orange photo",
        inherited: false,
        body: undefined,
        shared: "Shared orange photo",
      });
    {
      await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      {
        await page.setViewportSize({ width: 1280, height: 1000 });
        await expect(
          orange().getByRole("button", { name: "Remove media", exact: true }),
        ).toBeVisible();
      }
    }
    await orange().getByRole("button", { name: "Remove media", exact: true }).click();
    await expect(orange()).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await read()).renditions.find(
            (r: { social_account_id: string }) => r.social_account_id === accounts[0].id,
          ).segments[0].media,
      )
      .toEqual([]);
    await page.getByRole("button", { name: "Add media", exact: true }).click();
    const picker = page.getByRole("dialog");
    await picker.getByRole("tab", { name: "Library", exact: true }).click();
    await picker.getByRole("button", { name: "Select account-photo-0.png", exact: true }).click();
    await picker.getByRole("button", { name: /^Add/ }).click();
    await expect(orange()).toBeVisible();
    await expect
      .poll(
        async () =>
          (await read()).renditions.find(
            (r: { social_account_id: string }) => r.social_account_id === accounts[0].id,
          ).segments[0].media[0]?.id,
      )
      .toBe(media[0].id);
    await page.waitForLoadState("networkidle");
    await page.reload();
    await tab(0).click();
    await expect(orange().locator("img")).toHaveAttribute("alt", "Bluesky orange photo");
    await orange().getByRole("button", { name: "Alt text", exact: true }).click();
    await orange().getByRole("textbox", { name: "Alt text", exact: true }).fill("");
    await orange().getByRole("button", { name: "Done", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await read()).renditions.find(
            (r: { social_account_id: string }) => r.social_account_id === accounts[0].id,
          ).segments[0].media[0].alt_text ?? "",
      )
      .toBe("");
    await page.waitForLoadState("networkidle");
    await page.reload();
    await tab(0).click();
    await expect(orange().locator("img")).toHaveAttribute("alt", "");
    await page.getByRole("button", { name: "Add media", exact: true }).click();
    await picker.getByRole("tab", { name: "Library", exact: true }).click();
    await picker.getByRole("button", { name: "Select account-photo-2.png", exact: true }).click();
    await picker.getByRole("button", { name: /^Add/ }).click();
    const blue = preview.locator(`[data-composer-media-id="${media[2].id}"]`);
    await expect(blue.locator("img")).toHaveAttribute("alt", "Library blue photo");
    await expect
      .poll(
        async () =>
          (await read()).renditions
            .find((r: { social_account_id: string }) => r.social_account_id === accounts[0].id)
            .segments[0].media.find((m: { id: string }) => m.id === media[2].id)?.alt_text,
      )
      .toBe("Library blue photo");
    await blue.getByRole("button", { name: "Remove media", exact: true }).click();
    // Joined outputs expose both source images, independently of active text focus.
    await tab(1).click();
    const green = preview.locator(`[data-composer-media-id="${media[1].id}"]`);
    await green.getByRole("button", { name: "Remove media", exact: true }).click();
    await expect
      .poll(async () => {
        const detail = await read();
        const linked = detail.renditions.find(
          (r: { social_account_id: string }) => r.social_account_id === accounts[1].id,
        );
        return linked.segments[0].media.map((m: { id: string }) => m.id);
      })
      .toEqual([media[0].id]);
    await page.waitForLoadState("networkidle");
    await page.reload();
    await tab(1).click();
    await expect(green).toHaveCount(0);
    await expect(orange().locator("img")).toHaveAttribute("alt", "Shared orange photo");
    await composerDestinations(page).getByRole("tab", { name: "All", exact: true }).click();
    const sharedOrange = page.locator(`[data-composer-media-id="${media[0].id}"]`);
    await sharedOrange.getByRole("button", { name: "Alt text", exact: true }).click();
    await sharedOrange
      .getByRole("textbox", { name: "Alt text", exact: true })
      .fill("Updated shared photo");
    await sharedOrange.getByRole("button", { name: "Done", exact: true }).click();
    await expect
      .poll(async () => (await read()).segments[0].media[0].alt_text)
      .toBe("Updated shared photo");
    // Removing the green photo here decided nothing about the orange one, so it follows.
    await tab(1).click();
    await expect(orange().locator("img")).toHaveAttribute("alt", "Updated shared photo");
    await expect(green).toHaveCount(0);
    // This account wrote its own alt text, even though it is empty.
    await tab(0).click();
    await expect(orange().locator("img")).toHaveAttribute("alt", "");
    const detail = await read();
    const sent = accounts.map((account) =>
      detail.renditions
        .find((r: { social_account_id: string }) => r.social_account_id === account.id)
        .segments[0].output_media.map((m: { id: string; alt_text?: string }) => ({
          id: m.id,
          alt: m.alt_text ?? "",
        })),
    );
    expect(sent).toEqual([
      [{ id: media[0].id, alt: "" }],
      [{ id: media[0].id, alt: "Updated shared photo" }],
    ]);
    expect(
      detail.segments.map((s: { media: { id: string; alt_text: string }[] }) =>
        s.media.map((m) => ({ id: m.id, alt: m.alt_text })),
      ),
    ).toEqual([
      [{ id: media[0].id, alt: "Updated shared photo" }],
      [{ id: media[1].id, alt: "Shared green photo" }],
    ]);
    expect(preparationAttempts).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});

test.describe("alt text failure", () => {
  test("a failed automatic alt text draft stays inside the media editor", async ({
    page,
    request,
  }) => {
    await captionFailure(page, request, 502);
  });

  test("a trial allowance stop keeps manual alt text available", async ({ page, request }) => {
    await captionFailure(page, request, 402);
  });

  async function captionFailure(page: Page, request: APIRequestContext, status: 402 | 502) {
    test.setTimeout(120_000);
    const auth = await registerUser(request, `alt-text-failure-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Alt text failure");
    const headers = { Authorization: `Bearer ${auth.token}` };
    const accountID = randomUUID();
    execute(
      `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${accountID}','${workspace.id}','alt-${accountID}','bluesky','${accountID}','altcaptions','\\x00',true);`,
    );
    const buffer = await sharp({
      create: { width: 640, height: 360, channels: 3, background: "#6b7f52" },
    })
      .png()
      .toBuffer();
    const uploaded = await request.post("/api/v1/media/upload", {
      headers,
      multipart: {
        workspace_id: workspace.id,
        file: { name: "alt-failure.png", mimeType: "image/png", buffer },
      },
    });
    expect(uploaded.ok(), await uploaded.text()).toBeTruthy();
    const body = "A calm launch photo";
    const publication = await createPublication(request, auth.token, workspace.id, body, {
      title: "Alt text failure",
      contentProfile: "image_post",
      segments: [{ body }],
      renditions: [{ social_account_id: accountID }],
    });
    const detail =
      "Your trial includes $3 of AI. You can use AI again when your paid plan starts. You can keep writing and publishing without AI.";
    let captionAttempts = 0;
    await page.route("**/api/v1/media/*/alt-text/generate", (route) => {
      captionAttempts += 1;
      if (status === 402)
        return route.fulfill({ status, json: { status, code: "ai_allowance_used", detail } });
      if (captionAttempts === 1) {
        return route.fulfill({ status: 502, json: { detail: "Caption provider unavailable" } });
      }
      return route.fulfill({ json: { alt_text: "A calm launch photo" } });
    });
    await authenticatePage(page, auth.token);
    await page.goto(`/publications/${publication.id}?workspace_id=${workspace.id}`);
    await page.getByRole("button", { name: "Add media", exact: true }).click();
    const picker = page.getByRole("dialog");
    await picker.getByRole("tab", { name: "Library", exact: true }).click();
    await picker.getByRole("button", { name: "Select alt-failure.png", exact: true }).click();
    await picker.getByRole("button", { name: /^Add/ }).click();

    await expect(
      page.getByRole("button", { name: "Add alt text", exact: true }).first(),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);

    await page.locator(`#composer-destination-${accountID}`).click();
    await expect(
      page
        .getByTestId("composer-variant-toolbar")
        .getByRole("button", { name: "Platform settings", exact: true }),
    ).toBeEnabled();

    const tile = page
      .getByTestId("composer-account-preview")
      .locator("[data-composer-media-id]")
      .first();
    const altButton = tile.getByRole("button", { name: "Add alt text", exact: true });
    await altButton.click();
    const altField = tile.getByRole("textbox", { name: "Alt text", exact: true });
    if (status === 402) {
      await expect(tile.getByText(detail)).toBeVisible();
      await expect(tile.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
      await altField.fill("A calm launch photo");
      await altField.blur();
    } else {
      const failure = tile.getByText(
        "OpenPost could not generate alt text. You can try again or write it yourself.",
        { exact: true },
      );
      await expect(failure).toBeVisible();
      await tile.getByRole("button", { name: "Try again", exact: true }).click();
      await expect(altField).toHaveValue("A calm launch photo");
      await expect(failure).not.toBeVisible();
    }

    type SavedMedia = { alt_text?: string };
    type SavedSegment = { media?: SavedMedia[] };
    await expect
      .poll(async () => {
        const saved = (await (
          await request.get(`/api/v1/publications/${publication.id}`, { headers })
        ).json()) as {
          segments: SavedSegment[];
          renditions: Array<{ segments: SavedSegment[] }>;
        };
        return [...saved.segments, ...saved.renditions.flatMap((item) => item.segments)]
          .flatMap((segment) => segment.media ?? [])
          .map((item) => item.alt_text)
          .filter(Boolean);
      })
      .toContain("A calm launch photo");
  }
});

test.describe("cover handoff", () => {
  async function fixture(page: Page, request: APIRequestContext) {
    const auth = await registerUser(request, `cover-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Video covers");
    const accounts = [randomUUID(), randomUUID()];
    for (const [index, id] of accounts.entries()) {
      execute(
        `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${id}','${workspace.id}','cover-${id}','youtube','${id}','channel${index}','\\x00',true);`,
      );
    }
    const headers = { Authorization: `Bearer ${auth.token}` };
    const upload = await request.post("/api/v1/media/upload", {
      headers,
      multipart: {
        workspace_id: workspace.id,
        file: {
          name: "product-demo.mp4",
          mimeType: "video/mp4",
          buffer: await readFile(
            new URL("./fixtures/product-screenshots/study-sos-demo.mp4", import.meta.url),
          ),
        },
      },
    });
    expect(upload.ok(), await upload.text()).toBeTruthy();
    const video = await upload.json();
    const publication = await createPublication(
      request,
      auth.token,
      workspace.id,
      "Keep my actual product demo.",
      {
        title: "A real product demo",
        contentProfile: "video_post",
        social_account_ids: accounts,
        mediaIDs: [video.id],
      },
    );
    let control = "media_picker";
    await page.route("**/api/v1/capabilities/resolve", (route) =>
      route.fulfill({
        json: {
          accounts: accounts.map((id) => ({
            account_id: id,
            provider: "youtube",
            profile: "video_post",
            output_profile: "youtube.video",
            compatible: true,
            text_limit: 5000,
            media: { min_count: 1, max_count: 1, allowed_mimes: ["video/mp4"] },
            settings: [
              {
                key: control === "cover_frame" ? "cover_timestamp_ms" : "thumbnail_media_id",
                label: "Thumbnail",
                type: control === "cover_frame" ? "number" : "text",
                scope: "destination",
                group: "content",
                control,
                required: false,
                message_key: "",
              },
            ],
            issues: [],
            active_constraints: {},
            immediate_readiness: { state: "healthy", publishable: true },
            scheduled_readiness: { state: "healthy", publishable: true },
          })),
        },
      }),
    );
    await authenticatePage(page, auth.token);
    const path = `/api/v1/publications/${publication.id}`;
    await page.goto(`/publications/${publication.id}`);
    const openSettings = async () => {
      await page.locator(`#composer-destination-${accounts[0]}`).click();
      await openComposerPlatformSettings(page);
      await expect(page.getByRole("button", { name: "Use this frame", exact: true })).toBeVisible();
    };
    return {
      headers,
      path,
      video,
      accounts,
      workspace,
      openSettings,
      setControl: (value: string) => {
        control = value;
      },
    };
  }

  test("an edited source frame returns only to its destination cover and survives reload", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const setup = await fixture(page, request);
    await setup.openSettings();
    const candidates = page
      .getByRole("group", { name: "Frames from this video" })
      .getByRole("button");
    await expect(candidates).toHaveCount(5);
    const cdp = await page.context().newCDPSession(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await candidates.nth(2).focus();
    await candidates.nth(2).press("Enter");
    await expect(candidates.nth(2)).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Edit this frame", exact: true }).press("Enter");
    await expect(page).toHaveURL(/\/image-editor\/[^?]+\?.*return_token=/);
    await expect(page.getByRole("application", { name: "Design canvas" })).toBeVisible();
    await page.getByRole("button", { name: "Back to post", exact: true }).click();
    await expect(
      page.getByRole("dialog").getByRole("button", { name: "Edit this frame", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("img", { name: "A custom cover image is selected." })).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: "Edit this frame", exact: true }).click();
    await expect(page.getByRole("application", { name: "Design canvas" })).toBeVisible();
    await page.getByRole("button", { name: "Text", exact: true }).click();
    await page.getByTestId("image-editor-stage").click();
    await page.keyboard.insertText("A real product demo");
    await page.keyboard.press("Escape");
    await page
      .getByRole("banner")
      .getByRole("button", { name: "Use as cover", exact: true })
      .click();
    const exportDialog = page.getByRole("dialog", { name: "Export design" });
    await expect(exportDialog.getByRole("img", { name: "Page 1 preview" })).toBeVisible({
      timeout: 30_000,
    });
    await exportDialog.getByRole("button", { name: "Use as cover", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("img", { name: "A custom cover image is selected." }),
    ).toBeVisible({
      timeout: 30_000,
    });
    const saved = async () => (await request.get(setup.path, { headers: setup.headers })).json();
    await expect
      .poll(
        async () =>
          (await saved()).renditions.find(
            (item: any) => item.social_account_id === setup.accounts[0],
          ).settings.thumbnail_media_id,
      )
      .toBeTruthy();
    const result = await saved();
    const coverID = result.renditions.find(
      (item: any) => item.social_account_id === setup.accounts[0],
    ).settings.thumbnail_media_id;
    expect(coverID).not.toBe(setup.video.id);
    expect(
      result.renditions.find((item: any) => item.social_account_id === setup.accounts[1]).settings
        .thumbnail_media_id,
    ).toBeFalsy();
    expect(result.segments[0].media.map((item: any) => item.id)).toEqual([setup.video.id]);
    {
      await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await expect(page.locator("html")).toHaveAttribute("data-theme-scheme", "light");
      {
        await page.setViewportSize({ width: 1440, height: 900 });
        await dialog
          .getByRole("img", { name: "A custom cover image is selected." })
          .scrollIntoViewIfNeeded();
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await setup.openSettings();
    await expect(
      page.getByRole("img", { name: "A custom cover image is selected." }),
    ).toBeVisible();
    expect(
      (await saved()).renditions.find((item: any) => item.social_account_id === setup.accounts[0])
        .settings.thumbnail_media_id,
    ).toBe(coverID);
    expect(errors).toEqual([]);
  });
});

test.describe("media reports", () => {
  type MediaInput = { media_id: string; alt_text?: string };
  type CapturedPublication = {
    segments?: { media?: MediaInput[] }[];
    renditions?: { segments?: { media?: MediaInput[] }[] }[];
  };
  type CapabilityRequest = {
    account_settings: NonNullable<
      components["schemas"]["ResolveCapabilitiesInputBody"]["account_settings"]
    >;
    account_segments?: Record<string, { media?: MediaInput[] }[]>;
  };

  for (const { destinationOnly, provider, outputProfile, count } of [
    { destinationOnly: false, provider: "instagram", outputProfile: "instagram.feed", count: 1 },
    {
      destinationOnly: true,
      provider: "linkedin",
      outputProfile: "linkedin.multi_image",
      count: 6,
    },
  ]) {
    test(`saved publication media stays editable (${outputProfile}, ${count}, destination only: ${destinationOnly})`, async ({
      page,
      request,
    }) => {
      const auth = await registerUser(request, `media-reports-${randomUUID()}@example.com`);
      const workspace = await createWorkspace(request, auth.token, "Media reports");
      const created = await createPublication(
        request,
        auth.token,
        workspace.id,
        "A photo https://example.com",
      );
      const media = {
        id: "image-report",
        mime_type: "image/png",
        size: 1024,
        alt_text: "A scene open in the editor",
        url: "/media/image-report",
        width: 1080,
        height: 1080,
      };
      const attachments = Array.from({ length: count }, (_, index) => ({
        ...media,
        id: index === count - 1 ? media.id : `${media.id}-${index}`,
        url: `/media/${index === count - 1 ? media.id : `${media.id}-${index}`}`,
      }));
      const segment = {
        id: "segment-report",
        position: 0,
        body: created.source_text,
        media: destinationOnly ? [] : attachments,
      };
      const account = {
        id: "instagram-report",
        workspace_id: workspace.id,
        platform: provider,
        account_id: "instagram-report",
        account_name: "Instagram report",
        account_username: "report",
        is_active: true,
      };
      const publication = {
        ...created,
        content_profile: "image_post",
        segments: [segment],
        media: destinationOnly ? [] : attachments,
        renditions: [
          {
            id: "rendition-report",
            social_account_id: account.id,
            platform: provider,
            profile: "image_post",
            output_profile: outputProfile,
            format_locked: true,
            body: segment.body,
            settings: {},
            media: attachments,
            segments: [
              {
                ...segment,
                id: "rendition-segment-report",
                publication_segment_id: segment.id,
                media_inherited: !destinationOnly,
                media: attachments,
              },
            ],
          },
        ],
      };
      await authenticatePage(page, auth.token);
      await page.route("**/api/v1/accounts?**", (route) => route.fulfill({ json: [account] }));
      // Sidebar lists seed the detail cache, so every read must describe the same saved post.
      await page.route("**/api/v1/publications?**", async (route) => {
        const response = await route.fetch();
        // SAFETY: The real publications list endpoint returns objects with schema-required IDs.
        const publications = (await response.json()) as { id: string }[];
        await route.fulfill({
          response,
          json: publications.map((item) => (item.id === publication.id ? publication : item)),
        });
      });
      const saves: CapturedPublication[] = [];
      await page.route(`**/api/v1/publications/${created.id}`, async (route) => {
        if (route.request().method() === "GET") return route.fulfill({ json: publication });
        saves.push(route.request().postDataJSON());
        return route.fulfill({ json: { ...publication, revision: 2 } });
      });
      await page.route("**/api/v1/media/metadata**", (route) =>
        route.fulfill({
          json: {
            media: attachments.map((item) => ({ ...item, alt_text: "Library description" })),
          },
        }),
      );
      const requests: CapabilityRequest[] = [];
      await page.route("**/api/v1/capabilities/resolve", (route) => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({
          json: {
            accounts: [
              {
                account_id: account.id,
                provider,
                profile: "image_post",
                output_profile: outputProfile,
                label: "Instagram feed",
                compatible: true,
                settings: [],
                issues:
                  count > 1 || outputProfile === "instagram.story"
                    ? [
                        {
                          severity: "error",
                          code: "media_size",
                          message: "Replace this image.",
                          provider,
                          media_id: media.id,
                        },
                      ]
                    : [],
                media: { min_count: 1, max_count: 1, allowed_mimes: ["image/png"] },
                content: {},
                active_constraints: {},
                immediate_readiness: { state: "healthy", publishable: true },
                scheduled_readiness: { state: "healthy", publishable: true },
              },
            ],
          },
        });
      });
      await page.route("**/media/image-report*", (route) =>
        route.fulfill({
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAEElEQVR4nGL6//8/IAAA//8GBgMAt2YRIQAAAABJRU5ErkJggg==",
            "base64",
          ),
        }),
      );
      await page.goto(`/publications/${created.id}`);
      await expect.poll(() => requests.length).toBeGreaterThan(0);
      expect.soft(requests[0].account_settings[account.id]).not.toHaveProperty("share_to_feed");
      expect.soft(requests[0].account_settings[account.id]).not.toHaveProperty("is_trial_reel");
      if (destinationOnly) {
        const request = requests.at(-1)!;
        expect(request.account_segments?.[account.id]?.[0]?.media).toEqual(
          attachments.map((item) => ({ media_id: item.id, alt_text: item.alt_text })),
        );
        await page.locator(`#composer-destination-${account.id}`).click();
        if (count > 1) {
          await page.getByTestId("composer-validation-control").click();
          await page.getByRole("button", { name: /^Edit:.*Replace this image/ }).click();
          const inventory = page.getByTestId("composer-media-editor");
          await expect(inventory.locator("[data-composer-media-id]")).toHaveCount(count);
          await expect(inventory.locator(`[data-composer-media-id="${media.id}"]`)).toBeFocused();
        } else {
          await expect(
            page.getByRole("button", { name: "Remove media", exact: true }),
          ).toBeVisible();
        }
      }
      await page
        .locator(`[data-composer-media-id="${media.id}"]`)
        .getByRole("button", { name: /^(Add alt text|Alt text)$/ })
        .click();
      await expect(page.getByPlaceholder("Alt text…")).toHaveValue(media.alt_text);
      {
        await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
        {
          await expect(page.getByPlaceholder("Alt text…")).toBeVisible();
          await page
            .getByRole("button", { name: "Done", exact: true })
            .evaluate((element) => element.scrollIntoView({ block: "center" }));
        }
      }
      await page.getByPlaceholder("Alt text…").fill("Updated publication description");
      await page.getByPlaceholder("Alt text…").blur();
      await expect
        .poll(() =>
          saves.some((saved) =>
            saved.renditions?.[0]?.segments?.[0]?.media?.some(
              (item) => item.alt_text === "Updated publication description",
            ),
          ),
        )
        .toBe(true);
    });
  }
});
