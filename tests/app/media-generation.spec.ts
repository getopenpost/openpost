import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { generationKey } from "../../scripts/e2e-media-generation";
import { addWorkspaceMember, authenticatePage, createWorkspace, registerUser } from "./helpers";

test.use({ serviceWorkers: "block" });

async function studio(page: Page, request: APIRequestContext, connected = true) {
  const auth = await registerUser(request, `generation-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const headers = { Authorization: `Bearer ${auth.token}` };
  if (connected) {
    const saved = await request.put("/api/v1/media-generation/connection", {
      headers,
      data: { workspace_id: workspace.id, api_key: generationKey },
    });
    expect(saved.status(), await saved.text()).toBe(204);
  }
  await authenticatePage(page, auth.token);
  return { auth, workspace, headers };
}

test("an admin adds, replaces and removes the workspace key", async ({ page, request }) => {
  const { auth, workspace } = await studio(page, request, false);
  await page.goto("/settings?tab=general");
  const settings = page.locator("#media-generation");
  await settings.getByRole("button", { name: "Add key" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Studio Router API key").fill("wrong");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toContainText("does not accept this API key");
  await dialog.getByLabel("Studio Router API key").fill(generationKey);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(settings).toContainText("This workspace uses a saved key.");
  await expect(page.locator("body")).not.toContainText(generationKey);
  await settings.getByRole("button", { name: "Remove key" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove key" }).click();
  await expect(settings.getByRole("button", { name: "Add key" })).toBeVisible();

  const editor = await addWorkspaceMember(
    request,
    auth.token,
    workspace.id,
    `editor-${randomUUID()}@example.com`,
    "editor",
  );
  await authenticatePage(page, editor.token);
  await page.goto("/media");
  await page.getByRole("button", { name: "Add media", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Device" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Generate" })).toHaveCount(0);
});

test("a clip made in the composer joins the post", async ({ page, request }) => {
  await studio(page, request);
  await page.goto("/");
  await page.getByRole("button", { name: "Add media", exact: true }).click();
  const picker = page.getByRole("dialog");
  await picker.getByRole("tab", { name: "Generate" }).click();
  await expect(picker.getByRole("button", { name: "Generate" })).toBeDisabled();
  await expect(picker.getByRole("button", { name: "Audio" })).toHaveCount(0);

  // The form is whatever the model list says, without settings it cannot show.
  await expect(picker.getByLabel("Seconds")).toHaveValue("4");
  await expect(picker).not.toContainText("Layers");
  await picker.getByRole("button", { name: "More settings" }).click();
  await expect(picker.getByLabel("Grain level")).toBeVisible();

  await picker.getByLabel("Prompt").fill("A kettle starts to steam");
  await expect(picker).toContainText("About $0.12");
  await picker.getByLabel("Seconds").fill("40");
  await expect(picker).toContainText("Duration must be at most 12.");
  await picker.getByLabel("Seconds").fill("6");
  await expect(picker).toContainText("About $0.18");
  await picker.getByRole("button", { name: "Generate" }).click();
  const card = picker.getByRole("article", { name: "A kettle starts to steam" });
  await expect(card.locator("video")).toBeVisible({ timeout: 60_000 });
  await expect(card).toContainText("Sample Motion · $0.12");
  await card.getByRole("button", { name: "Add" }).click();
  await expect(picker).toHaveCount(0);
  await expect(page.locator('[data-testid="composer-media-item"], video').first()).toBeVisible();

  const boundary = Number(process.env.OPENPOST_APP_E2E_PORT ?? 18180) + 12;
  const sent = await request.get(`http://127.0.0.1:${boundary}/studiorouter/requests`);
  expect(await sent.json()).toContainEqual({
    model: "sample-motion",
    mode: "write",
    prompt: "A kettle starts to steam",
    options: { duration: 6 },
  });
});

test("a generation whose answer was lost is not paid for twice", async ({ page, request }) => {
  await studio(page, request);
  const prompt = `Fog lifts ${randomUUID()}`;
  await page.route(
    "**/api/v1/media-generations",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await page.goto("/media");
  const generate = async () => {
    await page.getByRole("button", { name: "Add media", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("tab", { name: "Generate" }).click();
    await dialog.getByLabel("Prompt").fill(prompt);
    await dialog.getByRole("button", { name: "Generate" }).click();
    return dialog;
  };
  const first = await generate();
  await expect(first.getByRole("alert")).toBeVisible();
  await expect(first.getByRole("article", { name: prompt })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(first).toHaveCount(0);
  const answered = page.waitForResponse(
    (response) =>
      response.url().endsWith("/media-generations") && response.request().method() === "POST",
  );
  const again = await generate();
  expect((await answered).ok()).toBe(true);
  const card = again.getByRole("article", { name: prompt });
  await expect(card.locator("video")).toBeVisible({ timeout: 60_000 });
  await expect(card).toHaveCount(1);
  const boundary = Number(process.env.OPENPOST_APP_E2E_PORT ?? 18180) + 12;
  const sent = await request.get(`http://127.0.0.1:${boundary}/studiorouter/requests`);
  const made = ((await sent.json()) as { prompt?: string }[]).filter(
    (entry) => entry.prompt === prompt,
  );
  expect(made).toHaveLength(1);
});

test("a refused retry keeps the key of a lost answer", async ({ page, request }) => {
  await studio(page, request);
  const prompt = `Snow melts ${randomUUID()}`;
  const keys: (string | undefined)[] = [];
  await page.route("**/api/v1/media-generations", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length === 2) return route.fulfill({ status: 403, json: { detail: "No access" } });
    const response = await route.fetch();
    if (keys.length === 1) return route.abort();
    await route.fulfill({ response });
  });
  await page.goto("/media");
  await page.getByRole("button", { name: "Add media", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "Generate" }).click();
  await dialog.getByLabel("Prompt").fill(prompt);
  for (const sent of [1, 2, 3]) {
    await dialog.getByRole("button", { name: "Generate" }).click();
    await expect.poll(() => keys.length).toBe(sent);
  }
  expect(new Set(keys).size).toBe(1);
  await expect(dialog.getByRole("article", { name: prompt })).toHaveCount(1);
});

test("a lost answer keeps its key when an earlier panel is answered later", async ({
  page,
  request,
}) => {
  await studio(page, request);
  const prompt = `Rain stops ${randomUUID()}`;
  const answerFirst = Promise.withResolvers<void>();
  let firstAnswered = false;
  const keys: (string | undefined)[] = [];
  await page.route("**/api/v1/media-generations", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(route.request().headers()["idempotency-key"]);
    const attempt = keys.length;
    const response = await route.fetch();
    if (attempt === 1) await answerFirst.promise;
    if (attempt === 2) return route.abort();
    if (attempt === 1) firstAnswered = true;
    await route.fulfill({ response });
  });
  await page.goto("/media");
  const generate = async () => {
    await page.getByRole("button", { name: "Add media", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("tab", { name: "Generate" }).click();
    await dialog.getByLabel("Prompt").fill(prompt);
    await dialog.getByRole("button", { name: "Generate" }).click();
    return dialog;
  };
  const first = await generate();
  await expect.poll(() => keys.length).toBe(1);
  await page.keyboard.press("Escape");
  await expect(first).toHaveCount(0);
  const second = await generate();
  await expect(second.getByRole("alert")).toBeVisible();
  // The first panel is done with its key once the list it asks for after the answer is here.
  const refresh = page.waitForRequest(
    (sent) =>
      firstAnswered &&
      sent.method() === "GET" &&
      new URL(sent.url()).pathname.endsWith("/media-generations"),
  );
  answerFirst.resolve();
  await (await (await refresh).response())?.finished();
  await second.getByRole("button", { name: "Generate" }).click();
  await expect.poll(() => keys.length).toBe(3);
  expect(new Set(keys).size).toBe(1);
  await expect(second.getByRole("article", { name: prompt })).toHaveCount(1);
});

test("a picture from Media starts a clip, and a failure keeps its reason", async ({
  page,
  request,
}) => {
  const { workspace, headers } = await studio(page, request);
  const upload = await request.post("/api/v1/media/upload", {
    headers,
    multipart: {
      workspace_id: workspace.id,
      file: {
        name: "kettle.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          "base64",
        ),
      },
    },
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  await page.goto("/media");
  await page.getByRole("button", { name: "Add media", exact: true }).click();
  const dialog = page.getByRole("dialog").first();
  await dialog.getByRole("tab", { name: "Generate" }).click();
  await dialog.getByLabel("Mode", { exact: true }).click();
  await page.getByRole("option", { name: "From a picture" }).click();
  await dialog.getByRole("button", { name: "Choose" }).click();
  const library = page.getByRole("dialog", { name: "Picture" });
  await expect(library.getByRole("tab", { name: "Generate" })).toHaveCount(0);
  await library.getByRole("button", { name: /kettle\.png/ }).click();
  await library.getByRole("button", { name: "Add media" }).click();
  await expect(library).toHaveCount(0);
  await expect(dialog).toContainText("About $0.12");
  await dialog.getByLabel("Prompt").fill("Something impossible");
  await dialog.getByRole("button", { name: "Generate" }).click();
  await expect(dialog.getByRole("alert")).toContainText("The sample model could not make this.", {
    timeout: 60_000,
  });
  await dialog.getByLabel("Prompt").fill("");
  await dialog.getByRole("button", { name: "Use these settings again" }).click();
  await expect(dialog.getByLabel("Prompt")).toHaveValue("Something impossible");
});

test("the Image Editor draws with a workspace model and keeps its review step", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const { workspace } = await studio(page, request);
  await page.setViewportSize({ width: 1440, height: 900 });
  const models = "**/api/v1/media-generation/models*";
  await page.route(models, (route) => route.fulfill({ status: 503, json: {} }));
  const connection = "**/api/v1/media-generation/connection*";
  await page.route(connection, (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto(`/image-editor/new?workspace=${workspace.id}`);
  await page.getByRole("button", { name: "New design", exact: true }).click();
  await expect(page.getByRole("application", { name: "Design canvas" })).toBeVisible();
  await page.getByRole("button", { name: "AI images" }).click();
  const panel = page.getByRole("dialog", { name: "AI images" });
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 30_000 });
  await expect(panel).not.toContainText("AI images are not turned on");
  await page.unroute(connection);
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel).toContainText("Could not load the models.", { timeout: 30_000 });
  await page.unroute(models);
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel).not.toContainText("Could not load the models.");
  await panel.getByLabel("Image action").click();
  await page.getByRole("option", { name: "Fill selection" }).click();
  await expect(panel).toContainText("Fill selection needs image models set up on the server.");
  await panel.getByLabel("Image action").click();
  await page.getByRole("option", { name: "Generate" }).click();
  await panel.getByLabel("Describe your image").fill("A tiled wall in the sun");
  await panel.locator("summary").click();
  await panel.getByLabel("Shape").click();
  await page.getByRole("option", { name: "9:16" }).click();
  await panel.getByRole("button", { name: "Generate image" }).click();
  const add = panel.getByRole("button", { name: "Add as new layer" });
  await expect(add).toBeEnabled({ timeout: 90_000 });
  await expect(panel).toContainText("$0.12");
  const layers = page.getByRole("tree", { name: "Layers", exact: true }).getByRole("treeitem");
  await expect(layers).toHaveCount(0);
  await add.click();
  await expect(layers).toHaveCount(1);
});

test("the Video Editor starts from the current frame and places the clip", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  await studio(page, request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/video-editor");
  await page.getByRole("button", { name: "New video", exact: true }).click();
  const start = page.getByRole("dialog", { name: "New video" });
  await start.getByRole("textbox", { name: "Project name" }).fill("Kettle");
  await start.getByRole("radio", { name: "OpenPost cloud" }).check();
  await start.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator("[data-document-menu]")).toBeVisible({ timeout: 30_000 });
  const assets = page.locator("#video-editor-assets-panel");
  await assets.getByRole("tab", { name: "Text", exact: true }).first().click();
  await page.getByRole("button", { name: "Add text", exact: true }).click();
  const clips = page.locator("[data-timeline-item-id]");
  await expect(clips).toHaveCount(1);

  await assets.getByRole("tab", { name: "Media", exact: true }).first().click();
  await assets.getByRole("tab", { name: "Generate", exact: true }).click();
  await assets.getByRole("tab", { name: "AI media" }).click();
  await assets.getByLabel("Mode", { exact: true }).click();
  await page.getByRole("option", { name: "From a picture" }).click();
  await assets.getByRole("button", { name: "Use current frame" }).click();
  await expect(assets.getByRole("button", { name: "Remove Picture 1" })).toBeVisible();
  await assets.getByLabel("Prompt").fill("The title drifts away");
  await assets.getByRole("button", { name: "Generate", exact: true }).click();
  const place = assets.getByRole("button", { name: "Add at playhead" });
  await expect(place).toBeVisible({ timeout: 60_000 });
  await place.click();
  await expect.poll(() => clips.count(), { timeout: 30_000 }).toBeGreaterThan(1);
});

test("an agent makes a clip and drafts a post with it", async ({ page, request }) => {
  const { workspace, headers } = await studio(page, request);
  const created = await request.post("/api/v1/api-tokens", {
    headers,
    data: { name: "Agent", scope: "mcp:full", workspace_id: workspace.id },
  });
  const { token } = await created.json();
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await request.post("/mcp", {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        jsonrpc: "2.0",
        id: randomUUID(),
        method: "tools/call",
        params: { name, arguments: { workspace_id: workspace.id, ...args } },
      },
    });
    const body = await response.json();
    expect(body.error, JSON.stringify(body)).toBeUndefined();
    expect(body.result.isError, JSON.stringify(body)).toBeFalsy();
    return body.result.structuredContent;
  };
  const { models } = await call("list_generation_models", { model: "sample-motion" });
  expect(models[0].modes[0].options.map((item: { name: string }) => item.name)).toContain(
    "duration",
  );
  const clip = {
    model: "sample-motion",
    mode: "write",
    prompt: "Clay on a wheel",
    options: { duration: 5 },
  };
  expect((await call("estimate_generation", clip)).cost_usd).toBe(0.15);
  const { generation } = await call("generate_media", clip);
  let media: string[] = [];
  await expect
    .poll(
      async () => {
        const status = await call("get_generation", { generation_id: generation.id });
        media = status.generation.result_media_ids;
        return status.generation.state;
      },
      { timeout: 60_000, intervals: [1_000] },
    )
    .toBe("completed");
  const { post } = await call("create_post", {
    content_profile: "short_video",
    source_text: "On the wheel today",
    media_ids: media,
    detail: "full",
  });
  expect(JSON.stringify(post)).toContain(media[0]);
});
