import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser, createPublication } from "./helpers";
import { execute } from "./database";

test("cancelling a native file drag clears the upload highlight without a final dragleave", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `media-drag-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Studio North");
  await authenticatePage(page, auth.token);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/media");
  await page.getByRole("button", { name: "Add media", exact: true }).click();
  const zone = page.getByRole("button", { name: /Drop files here/i });
  const idle = await zone.evaluate((button) => getComputedStyle(button).backgroundColor);
  const files = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["image"], "photo.png", { type: "image/png" }));
    return data;
  });
  await zone.dispatchEvent("dragenter", { dataTransfer: files });
  await expect(zone).not.toHaveCSS("background-color", idle);
  // Escape can interrupt a native file drag without sending drop or dragleave.
  await expect(zone).toHaveCSS("background-color", idle);
});

async function uploadPixel(
  request: APIRequestContext,
  token: string,
  workspaceId: string,
  name: string,
) {
  const upload = await request.post("/api/v1/media/upload", {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      workspace_id: workspaceId,
      file: {
        name,
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAEElEQVR4nGL6//8/IAAA//8GBgMAt2YRIQAAAABJRU5ErkJggg==",
          "base64",
        ),
      },
    },
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  return upload.json();
}

test.describe("media corrupt upload", () => {
  test("Media upload reports corrupt PNG failure without a ready library asset", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `media-corrupt-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Image decode admission");
    await authenticatePage(page, auth.token);
    await page.goto("/media");
    await page.getByRole("button", { name: "Add media", exact: true }).click();
    const corruptBytes = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.from("This signature has no image pixels."),
    ]);
    await page.locator('input[type="file"]').setInputFiles({
      name: "corrupt.png",
      mimeType: "image/png",
      buffer: corruptBytes,
    });
    const failure = page.getByRole("alert");
    await expect(failure).toHaveText("image file could not be decoded");
    await expect(page.getByRole("button", { name: "Upload 1 file", exact: true })).toBeHidden();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(failure).toBeInViewport();
    const remove = page.getByRole("button", { name: "Remove corrupt.png", exact: true });
    await expect(remove).toBeInViewport();

    async function library() {
      const response = await request.get(`/api/v1/media?workspace_id=${workspace.id}`, {
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      expect(response.ok()).toBe(true);
      return (await response.json()).media;
    }

    // A rejected file retires its upload reservation.
    expect(await library()).toEqual([]);
    await remove.click();
    await page.getByRole("button", { name: "Add media", exact: true }).click();
    await page.locator('input[type="file"]').setInputFiles({
      name: "valid.png",
      mimeType: "image/png",
      buffer: await readFile("tests/app/fixtures/product-screenshots/openpost-logo.png"),
    });
    const details = page.getByRole("button", { name: "Open details for valid.png", exact: true });
    await expect(details).toBeVisible();
    const records = await library();
    expect(records).toHaveLength(1);
    expect(records[0].processing_status).toBe("ready");
    expect(records[0].width).toBeGreaterThan(0);
    expect(records[0].height).toBeGreaterThan(0);
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Open details for corrupt.png", exact: true }),
    ).toBeHidden();
    await details.click();
    const preview = page
      .getByRole("dialog", { name: "valid.png", exact: true })
      .getByRole("img")
      .first();
    await expect(preview).toBeVisible();
    await expect
      .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
  });
});

test.describe("media history", () => {
  test("Media history never restores another workspace or actor discovery", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `media-scope-${randomUUID()}@example.com`);
    const first = await createWorkspace(request, auth.token, "History first");
    const second = await createWorkspace(request, auth.token, "History second");
    // An empty library has nothing to search, so each workspace starts with one picture.
    for (const workspace of [first, second])
      await uploadPixel(request, auth.token, workspace.id, `${workspace.id}.png`);
    await authenticatePage(page, auth.token);
    await page.goto("/media");
    const search = page.getByRole("searchbox", {
      name: "Search media",
      exact: true,
    });
    const firstWorkspace = page.getByRole("button", {
      name: "Switch workspace: History first",
      exact: true,
    });
    const secondWorkspace = page.getByRole("button", {
      name: "Switch workspace: History second",
      exact: true,
    });
    await expect(firstWorkspace).toBeVisible();
    await search.fill("First workspace discovery");
    await expect(page.getByTestId("media-result-count")).toBeVisible();
    await page.getByRole("link", { name: "Studio", exact: true }).click();
    await firstWorkspace.click();
    await page.getByRole("menuitem", { name: /History second/ }).click();
    await expect(secondWorkspace).toBeVisible();
    await page.goBack();
    await expect(search).toHaveValue("");
    await secondWorkspace.click();
    await page.getByRole("menuitem", { name: /History first/ }).click();
    await expect(search).toHaveValue("");
    await search.fill("Original actor discovery");
    await expect(page.getByTestId("media-result-count")).toBeVisible();
    await page.getByRole("link", { name: "Studio", exact: true }).click();

    const otherEmail = `media-other-${randomUUID()}@example.com`;
    const other = await registerUser(request, otherEmail);
    const profile = await request.get("/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${other.token}` },
    });
    expect(profile.ok()).toBe(true);
    const user = await profile.json();
    execute(
      `INSERT INTO workspace_members(workspace_id,user_id,role,status) VALUES ('${first.id}','${user.id}','editor','active');`,
    );
    await authenticatePage(page, other.token);
    await page.reload();
    await expect(firstWorkspace).toBeVisible();
    await page.goBack();
    await expect(search).toHaveValue("");
    await expect(page.getByRole("button", { name: "Filters", exact: true })).toBeVisible();
  });
});

test.describe("media trash", () => {
  async function fixture(page: Page, request: APIRequestContext, referenced = false) {
    const auth = await registerUser(request, `media-trash-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Recoverable media");
    const headers = { Authorization: `Bearer ${auth.token}` };
    const name = `recoverable-${randomUUID()}.png`;
    const media = await uploadPixel(request, auth.token, workspace.id, name);
    if (referenced)
      await createPublication(request, auth.token, workspace.id, "Owned media reference", {
        contentProfile: "image_post",
        mediaIDs: [media.id],
      });
    await authenticatePage(page, auth.token);
    await page.goto("/media");
    const details = page.getByRole("button", { name: `Open details for ${name}`, exact: true });
    await details.click();
    const inspector = page.getByRole("dialog", { name, exact: true });
    await expect(
      referenced
        ? inspector.getByRole("link", { name: /Owned media reference/ })
        : inspector.getByText("This media is not used in any posts.", { exact: true }),
    ).toBeVisible();
    const read = async () => {
      const response = await request.get(
        `/api/v1/media?workspace_id=${workspace.id}&lifecycle=all`,
        {
          headers,
        },
      );
      expect(response.ok(), await response.text()).toBe(true);
      const body = await response.json();
      return body.media.find((item: { id: string }) => item.id === media.id);
    };
    return { name, details, inspector, read };
  }

  test("Media inspector moves media to Trash with Undo, and Trash restores it", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const { inspector, details, name, read } = await fixture(page, request);
    const original = await read();
    await inspector.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(inspector).toBeHidden();
    await expect(details).toBeHidden();
    await expect(page.locator("main h1")).toBeFocused();
    const trashed = await read();
    expect(trashed.trashed_at).toBeTruthy();
    expect(trashed.purge_after).toBeTruthy();

    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(details).toBeVisible();
    expect((await read()).trashed_at ?? "").toBe("");

    await details.click();
    await inspector.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(details).toBeHidden();
    const tabs = page.getByTestId("media-lifecycle-tabs");
    await tabs.getByRole("tab", { name: "Trash", exact: true }).click();
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: `Restore ${name}`, exact: true }).click();
    await tabs.getByRole("tab", { name: "Library", exact: true }).click();
    await expect(details).toBeVisible();
    await page.reload();
    await details.click();
    await expect(inspector).toBeVisible();
    const restored = await read();
    expect(restored.id).toBe(original.id);
    expect(restored.original_filename).toBe(original.original_filename);
    expect(restored.trashed_at ?? "").toBe("");
    expect(restored.purge_after ?? "").toBe("");
    expect(errors).toEqual([]);
  });

  test("Referenced media keeps the usage blocker without a delete request", async ({
    page,
    request,
  }) => {
    let deletions = 0;
    page.on("request", (event) => {
      if (event.method() === "POST" && event.url().includes("/media/batch-delete")) deletions++;
    });
    const { inspector, read } = await fixture(page, request, true);
    const original = await read();
    await inspector.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(
      inspector.getByRole("status").filter({ hasText: "can't be deleted or replaced" }),
    ).toBeVisible();
    await inspector.getByRole("button", { name: "More actions", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Crop", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /^Replace file/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(await read()).toEqual(original);
    expect(deletions).toBe(0);
  });
});

test("crop from Media opens the phone controls and preserves the original", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `media-crop-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Photo edits");
  const headers = { Authorization: `Bearer ${auth.token}` };
  const buffer = await sharp({
    create: { width: 720, height: 360, channels: 3, background: "#346556" },
  })
    .png()
    .toBuffer();
  const upload = await request.post("/api/v1/media/upload", {
    headers,
    multipart: {
      workspace_id: workspace.id,
      file: { name: "tram.png", mimeType: "image/png", buffer },
    },
  });
  expect(upload.ok()).toBe(true);
  const original = await upload.json();
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticatePage(page, auth.token);
  await page.goto("/media");
  const details = page.getByRole("button", { name: "Open details for tram.png" });
  await page.getByRole("button", { name: "Actions for tram.png" }).click();
  const crop = page.getByRole("menuitem", { name: "Crop", exact: true });
  await expect(crop).toBeVisible({ timeout: 3000 });
  await crop.click();
  const toolbar = page.getByTestId("image-editor-crop-options");
  await toolbar.getByLabel("Crop aspect ratio").click();
  await page.getByRole("option", { name: "Square · 1:1" }).click();
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({ path: "tmp/links-ux-mockups/crop-mobile.png", animations: "disabled" });
  expect(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().includes("/image-editor/designs/"),
  );
  await toolbar.getByRole("button", { name: "Apply crop" }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  expect((await response.json()).document).toMatchObject({ width_px: 360, height_px: 360 });
  await page.getByRole("banner").getByRole("button", { name: "Back", exact: true }).click();
  await expect(details).toBeVisible();
  const library = await request.get(`/api/v1/media?workspace_id=${workspace.id}`, { headers });
  expect((await library.json()).media).toContainEqual(
    expect.objectContaining({ id: original.id, width: 720, height: 360 }),
  );
});
