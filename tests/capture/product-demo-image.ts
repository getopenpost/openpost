import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { record, outputDirectory } from "./product-demo-recording";
import { renameDocument } from "../app/helpers";

import type { ImageEditorDocument } from "../../apps/web/src/lib/image-editor/types";

const assets = "tests/app/fixtures/product-demos";
const page4x5 = { width: 1080, height: 1350 };

export async function imageEditorDemo({
  page,
  request,
  workspaceID,
  token,
}: {
  page: Page;
  request: APIRequestContext;
  workspaceID: string;
  token: string;
}) {
  const headers = { Authorization: `Bearer ${token}` };
  const upload = async (name: string, mimeType: string, assetKind: string) => {
    const response = await request.post("/api/v1/media/upload", {
      headers,
      multipart: {
        workspace_id: workspaceID,
        source: "upload",
        asset_kind: assetKind,
        ...(assetKind === "library" ? { retention_class: "library" } : {}),
        file: { name, mimeType, buffer: await readFile(join(assets, name)) },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).id as string;
  };
  const fontID = await upload("Anton-Regular.ttf", "font/ttf", "brand_font");
  const kit = await request.put("/api/v1/image-editor/brand-kit", {
    headers,
    data: {
      workspace_id: workspaceID,
      name: "Lisbon",
      colors: [],
      text_styles: [],
      backgrounds: [],
      fonts: [
        {
          media_id: fontID,
          family: "Anton",
          weight: 400,
          style: "normal",
          license_acknowledged: true,
        },
      ],
    },
  });
  expect(kit.ok(), await kit.text()).toBe(true);
  const photoID = await upload("estrela-28.jpg", "image/jpeg", "library");
  // The library panel shows only the photo this story edits.
  await page.route("**/api/v1/media?**", (route) =>
    route.fulfill({
      json: {
        total: 1,
        limit: 40,
        offset: 0,
        media: [
          {
            id: photoID,
            workspace_id: workspaceID,
            original_filename: "estrela-28.jpg",
            mime_type: "image/jpeg",
            width: 2200,
            height: 1468,
            size: 451934,
            url: `/media/${photoID}`,
            thumbnail_url: `/media/${photoID}`,
            processing_status: "ready",
            processing_progress: 100,
            created_at: "2026-08-20T13:00:00Z",
            tags: [],
          },
        ],
      },
    }),
  );

  await page.goto(`/image-editor/new?workspace=${workspaceID}`);
  await expect(page.getByRole("heading", { name: "Choose a format" })).toBeVisible();
  const stage = page.getByTestId("image-editor-stage");
  const inspector = () => page.locator(".image-editor-inspector").last();
  const workspaceTab = (name: "Edit" | "Color") =>
    page
      .getByRole("tab", { name, exact: true })
      .or(page.getByRole("radio", { name, exact: true }))
      .first();
  const design = async (): Promise<ImageEditorDocument> => {
    const id = new URL(page.url()).pathname.split("/").at(-1);
    return (await (await request.get(`/api/v1/image-editor/designs/${id}`, { headers })).json())
      .document;
  };
  const layers = async () => (await design()).pages[0].layers;
  // Drags use page coordinates so the scene reads the same at any zoom.
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const box = (await stage.boundingBox())!;
    const scale = box.width / page4x5.width;
    await page.mouse.move(box.x + from.x * scale, box.y + from.y * scale);
    await page.waitForTimeout(120);
    await page.mouse.down();
    for (let step = 1; step <= 12; step++) {
      await page.mouse.move(
        box.x + (from.x + ((to.x - from.x) * step) / 12) * scale,
        box.y + (from.y + ((to.y - from.y) * step) / 12) * scale,
      );
      await page.waitForTimeout(12);
    }
    await page.mouse.up();
    await page.waitForTimeout(180);
  };
  const transform = async (values: [string, number][]) => {
    const fields = inspector();
    if (!(await fields.getByRole("spinbutton", { name: "Y", exact: true }).isVisible()))
      await fields.getByRole("button", { name: /^Transform/ }).click();
    for (const [name, value] of values) {
      const field = fields.getByRole("spinbutton", { name, exact: true });
      await field.fill(String(value));
      await field.press("Tab");
    }
  };
  // Each slider spans -100 to 100, so a drag from its center sets the value.
  const slide = async (name: string, value: number) => {
    const slider = page.getByRole("slider", { name, exact: true });
    await slider.scrollIntoViewIfNeeded();
    const box = (await slider.boundingBox())!;
    const x = box.x + box.width / 2;
    await page.mouse.move(x, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(x + (box.width * value) / 200, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);
  };
  const addText = async (text: string, size: number, y: number, letterSpacing: number) => {
    const textButton = page
      .locator("[role=dialog], [data-slot=popover-content]")
      .getByRole("button", { name: "Text", exact: true })
      .first();
    // The Add button toggles its panel, which can still be open from the last add.
    const add = page.getByRole("button", { name: "Add", exact: true }).first();
    await add.click();
    if (!(await textButton.isVisible({ timeout: 1000 }).catch(() => false))) await add.click();
    // The panel closes itself once the text is on the page.
    await textButton.click();
    const fields = inspector();
    await fields.locator("textarea").fill(text);
    await fields.locator("textarea").press("Tab");
    await fields.getByRole("button", { name: "Font family", exact: true }).click();
    await page.getByRole("button", { name: "Anton", exact: true }).first().click();
    await fields.getByRole("spinbutton", { name: "Size", exact: true }).fill(String(size));
    await fields.getByRole("spinbutton", { name: "Size", exact: true }).press("Tab");
    await fields.getByRole("button", { name: "Color", exact: true }).click();
    await page.getByRole("textbox", { name: "Hex color", exact: true }).fill("#FFFFFF");
    await page.getByRole("textbox", { name: "Hex color", exact: true }).press("Enter");
    await page.keyboard.press("Escape");
    const letterSpacingField = fields.getByRole("spinbutton", {
      name: "Letter spacing",
      exact: true,
    });
    if (!(await letterSpacingField.isVisible()))
      await fields.getByRole("button", { name: "More options", exact: true }).click();
    await fields
      .getByRole("spinbutton", { name: "Letter spacing", exact: true })
      .fill(String(letterSpacing));
    await fields.getByRole("spinbutton", { name: "Letter spacing", exact: true }).press("Tab");
    await fields.getByRole("button", { name: "Center", exact: true }).click();
    await transform([
      ["W", 1000],
      ["X", 40],
      ["Y", y],
    ]);
    await expect
      .poll(async () => (await layers()).some((layer) => layer.text?.text === text))
      .toBe(true);
  };

  await record(page, "image-editor", [
    {
      title: "Start with a photo",
      seconds: 4,
      hold: 900,
      run: async () => {
        await page.getByRole("button", { name: /Instagram portrait/ }).click();
        await expect(stage).toBeVisible();
        await renameDocument(page, "Lisboa · tram 28");
        await page.getByRole("button", { name: "Add", exact: true }).first().click();
        const photo = page.getByRole("button", { name: /estrela-28\.jpg/ });
        await expect(photo).toBeVisible();
        const box = (await stage.boundingBox())!;
        await photo.dragTo(stage, { targetPosition: { x: box.width / 2, y: box.height / 2 } });
        await page.getByRole("button", { name: "Close", exact: true }).last().click();
        await expect.poll(async () => (await layers()).length).toBe(1);
      },
    },
    {
      title: "Frame the shot",
      seconds: 4,
      hold: 900,
      run: async () => {
        // Scale the photo to the page height, then center the tram.
        let t = (await layers())[0].transform;
        await drag({ x: t.x + t.width, y: t.y + t.height }, { x: t.x + 2025, y: t.y + 1350 });
        await expect.poll(async () => (await layers())[0].transform.width).toBeGreaterThan(1900);
        t = (await layers())[0].transform;
        await drag({ x: 600, y: 900 }, { x: 600 - 68 - t.x, y: 900 - t.y });
        await expect.poll(async () => (await layers())[0].transform.x).toBeLessThan(-40);
      },
    },
    {
      title: "Grade the color",
      seconds: 7,
      hold: 1400,
      run: async () => {
        await workspaceTab("Color").click();
        await slide("Exposure", 6);
        await slide("Contrast", 32);
        await slide("Highlights", -30);
        await slide("Shadows", -20);
        await slide("Temperature", 20);
        await slide("Tint", 6);
        await slide("Vibrance", 40);
        // Flip to the untouched photo and back so the grade reads at GIF size.
        const compare = page.locator(".image-editor-inspector").last();
        await compare.getByRole("button", { name: "Before", exact: true }).click();
        await page.waitForTimeout(900);
        await compare.getByRole("button", { name: "After", exact: true }).click();
      },
    },
    {
      title: "Cut out the tram",
      seconds: 5,
      hold: 1200,
      run: async () => {
        await workspaceTab("Edit").click();
        // The cutout lands on a new layer above the untouched photo, aligned to it.
        await page.getByRole("menuitem", { name: "Layer", exact: true }).click();
        await page.getByRole("menuitem", { name: "Cut out subject" }).click();
        await expect(page.getByText(/Background removed/).first()).toBeVisible({
          timeout: 120_000,
        });
        await expect.poll(async () => (await layers()).length).toBe(2);
        const [photo, cutout] = await layers();
        expect(cutout.transform).toEqual(photo.transform);
      },
    },
    {
      title: "Set the title behind it",
      seconds: 6,
      hold: 1500,
      run: async () => {
        await addText("LISBOA", 330, 230, 6);
        // Send the title under the cutout so the tram sits in front of it.
        await page.getByRole("menuitem", { name: "Layer", exact: true }).click();
        await page.getByRole("menuitem", { name: /^Send backward/ }).click();
        await expect
          .poll(async () => (await layers()).map((layer) => layer.text?.text ?? "image"))
          .toEqual(["image", "LISBOA", "image"]);
      },
    },
    {
      title: "Add a finishing line",
      seconds: 4,
      hold: 1200,
      run: async () => {
        await addText("TRAM 28 · ESTRELA", 46, 150, 14);
        await page.keyboard.press("Escape");
      },
    },
    {
      title: "Ready to post",
      seconds: 4,
      hold: 2200,
      still: true,
      run: async () => {
        await page.getByRole("button", { name: "Export", exact: true }).click();
        const dialog = page.getByRole("dialog");
        const download = page.waitForEvent("download");
        await dialog.getByRole("button", { name: "Download", exact: true }).click();
        await (await download).saveAs(join(outputDirectory, "lisboa.png"));
        await page.keyboard.press("Escape");
        // Let the download toast leave; a status region keeps its text for screen readers.
        await page.mouse.move(640, 300);
        await page.waitForTimeout(4500);
        // End on the finished design without selection handles.
        await page.getByRole("menuitem", { name: "Select", exact: true }).click();
        await page.getByRole("menuitem", { name: /^Deselect/ }).click();
        await expect(page.getByRole("menu")).toHaveCount(0);
        await page.waitForTimeout(300);
      },
    },
  ]);
}
