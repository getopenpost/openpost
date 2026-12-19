import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { expect, test, type Page, type APIRequestContext } from "@playwright/test";
import { execute } from "../app/database";
import {
  authenticatePage,
  createPublication,
  createWorkspace,
  openComposerPlatformSettings,
  registerUser,
} from "../app/helpers";

const directory = "tmp/changelog";
const viewport = { width: 800, height: 720 };
test.skip(process.env.OPENPOST_CAPTURE_CHANGELOG !== "1", "Run bun run capture:changelog.");
test.use({
  viewport,
  deviceScaleFactor: 1,
  serviceWorkers: "block",
  trace: "off",
  actionTimeout: 8000,
});
test.setTimeout(90000);

test.afterEach(({}, result) => {
  if (result.status === "passed") {
    execFileSync(process.execPath, ["scripts/encode-changelog.mjs", result.title], {
      stdio: "inherit",
    });
  }
});

async function record(page: Page, action: () => Promise<void>) {
  const name = test.info().title;
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screencast.showActions({
    cursor: "pointer",
    fontSize: 1,
    duration: 350,
  });
  await page.screencast.start({
    path: directory + "/" + name + ".webm",
    size: viewport,
  });
  try {
    await page.waitForTimeout(600);
    await action();
    await page.waitForTimeout(1700);
  } finally {
    await page.screencast.stop();
  }
}

// Use a local draft and sample provider capabilities. No OAuth or provider writes.
async function openVideoSettings(
  page: Page,
  request: APIRequestContext,
  provider: "youtube" | "facebook",
  settings: Record<string, string>[],
) {
  const { token } = await registerUser(request, `clip-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Studio");
  const id = randomUUID();
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${id}','${workspace.id}','studio','${provider}','${id}','Studio','\\x00',true);`,
  );
  const upload = await request.post("/api/v1/media/upload", {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      workspace_id: workspace.id,
      file: {
        name: "lisbon.mp4",
        mimeType: "video/mp4",
        buffer: await readFile(
          new URL("../app/fixtures/product-demos/lisbon-praca.mp4", import.meta.url),
        ),
      },
    },
  });
  expect(upload.ok(), await upload.text()).toBeTruthy();
  const profile = provider === "youtube" ? "video_post" : "short_video";
  const post = await createPublication(request, token, workspace.id, "A morning in Lisbon", {
    contentProfile: profile,
    social_account_ids: [id],
    mediaIDs: [(await upload.json()).id],
  });
  const readiness = { state: "healthy", publishable: true };
  await page.route("**/api/v1/capabilities/resolve", (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            account_id: id,
            provider,
            profile,
            output_profile: provider === "youtube" ? "youtube.video" : "facebook.reel",
            compatible: true,
            text_limit: 5000,
            media: { min_count: 1, max_count: 1, allowed_mimes: ["video/mp4"] },
            settings: settings.map((field) => ({
              scope: "destination",
              group: "content",
              required: false,
              message_key: "",
              type: "text",
              ...field,
            })),
            issues: [],
            active_constraints: {},
            immediate_readiness: readiness,
            scheduled_readiness: readiness,
          },
        ],
      },
    }),
  );
  await authenticatePage(page, token);
  await page.goto("/publications/" + post.id);
  await page.locator("#composer-destination-" + id).click();
  await openComposerPlatformSettings(page);
  await expect(page.getByRole("dialog")).toBeVisible();
  return async () => {
    const response = await request.get("/api/v1/publications/" + post.id, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).renditions[0].settings;
  };
}

test("youtube-translations", async ({ page, request }) => {
  const saved = await openVideoSettings(page, request, "youtube", [
    {
      key: "default_language",
      label: "Original language",
      control: "language",
    },
    {
      key: "localizations",
      label: "Translated titles and descriptions",
      control: "structured_editor",
      type: "json",
    },
  ]);
  await page.locator("#destination-setting-default_language").fill("en");
  const language = page.locator("#destination-setting-localizations");
  await expect(language).toBeVisible();
  await record(page, async () => {
    await language.pressSequentially("pt-PT", { delay: 95 });
    await page.getByRole("button", { name: "Add translation" }).click();
    await page
      .getByLabel("Translated title", { exact: true })
      .pressSequentially("Uma manhã em Lisboa", { delay: 72 });
    await page
      .getByRole("dialog")
      .locator("textarea")
      .pressSequentially("Do Rossio até ao Tejo.", { delay: 55 });
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(saved).toMatchObject({
    default_language: "en",
    localizations: {
      "pt-PT": { title: "Uma manhã em Lisboa", description: "Do Rossio até ao Tejo." },
    },
  });
});

test("youtube-captions", async ({ page, request }) => {
  const saved = await openVideoSettings(page, request, "youtube", [
    {
      key: "caption_tracks",
      label: "Caption tracks",
      control: "structured_editor",
      type: "json",
      group: "media_accessibility",
    },
  ]);
  const addTrack = async (code: string, name: string, line: string) => {
    await page
      .locator("#destination-setting-caption_tracks")
      .pressSequentially(code, { delay: 100 });
    await page.getByLabel("Display name").last().pressSequentially(name, { delay: 80 });
    await page.getByLabel("Upload captions").setInputFiles({
      name: code + ".vtt",
      mimeType: "text/vtt",
      buffer: Buffer.from("WEBVTT\n\n00:00.000 --> 00:01.000\n" + line),
    });
    await expect(page.getByRole("button", { name: "Remove " + code + " captions" })).toBeVisible();
  };
  await addTrack("en", "English", "A morning in Lisbon");
  await record(page, async () => {
    await addTrack("pt", "Português", "Uma manhã em Lisboa");
    await addTrack("es", "Español", "Una mañana en Lisboa");
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(async () => (await saved()).caption_tracks).toHaveLength(3);
});

test("facebook-cover", async ({ page, request }) => {
  const saved = await openVideoSettings(page, request, "facebook", [
    {
      key: "thumbnail_media_id",
      label: "Thumbnail",
      control: "media_picker",
      type: "media",
      group: "media_accessibility",
    },
  ]);
  const frames = page.getByRole("group", { name: "Frames from this video" }).getByRole("button");
  await expect(frames).toHaveCount(5);
  const apply = page.getByRole("button", { name: "Use this frame", exact: true });
  await apply.scrollIntoViewIfNeeded();
  await record(page, async () => {
    for (const index of [1, 3, 2]) {
      await frames.nth(index).click();
      await page.waitForTimeout(900);
    }
    await apply.click();
    await expect(
      page.getByRole("img", { name: "A custom cover image is selected." }),
    ).toBeVisible();
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(async () => (await saved()).thumbnail_media_id).toBeTruthy();
});
