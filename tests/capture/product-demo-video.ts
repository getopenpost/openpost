import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createVideoEditorProject,
  installLocalVideoWorkspace,
} from "../app/product-capture-fixtures";
import { record } from "./product-demo-recording";

const assets = "tests/app/fixtures/product-demos";
const shots = ["lisbon-praca", "lisbon-graffiti", "lisbon-dance", "lisbon-night"] as const;
// Each shot is 4.8 seconds at 30 fps. Trimming its first 0.6 seconds leaves
// footage before every cut, which the transitions blend from.
const shotFrames = 144;
const headFrames = 18;
const look = process.env.OPENPOST_DEMO_VIDEO_LOOK ?? "warm";

export async function videoEditorDemo(page: Page) {
  const files = await Promise.all(
    [...shots.map((name) => [`${name}.mp4`, "video/mp4"]), ["lisbon-beat.mp3", "audio/mpeg"]].map(
      async ([name, type]) => ({
        name,
        type,
        bytes: (await readFile(join(assets, name))).toString("base64"),
      }),
    ),
  );
  await installLocalVideoWorkspace(page, files[0].bytes);
  await page.addInitScript((files) => {
    Object.defineProperty(window, "showOpenFilePicker", {
      configurable: true,
      value: async () =>
        files.map((source) => ({
          kind: "file",
          name: source.name,
          getFile: async () =>
            new File([Uint8Array.from(atob(source.bytes), (c) => c.charCodeAt(0))], source.name, {
              type: source.type,
            }),
        })),
    });
  }, files);
  await createVideoEditorProject(page, "Lisboa");
  const expand = page.getByRole("button", { name: /Expand assets panel/ });
  if (await expand.isVisible().catch(() => false)) await expand.click();

  const clip = (name: string) =>
    page.locator("[data-timeline-item-id]").filter({ hasText: name }).first();
  const rail = (name: string) =>
    page.getByRole("tab", { name, exact: true }).filter({ visible: true }).first();
  const effectsTab = (name: "Effects" | "Transitions") =>
    page
      .getByRole("tablist", { name: "Effects", exact: true })
      .getByRole("tab", { name, exact: true });
  const seek = async (frame: number) => {
    const timecode = [
      Math.floor(frame / 108_000),
      Math.floor(frame / 1800) % 60,
      Math.floor(frame / 30) % 60,
      frame % 30,
    ]
      .map((part) => String(part).padStart(2, "0"))
      .join(":");
    await page.getByRole("button", { name: /^Go to time/ }).click();
    const input = page.getByRole("textbox", { name: "Go to time", exact: true });
    await input.fill(timecode);
    await input.press("Enter");
    // Leave no focus tooltip on the time field in the recording.
    await page.waitForTimeout(150);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.getByRole("button", { name: /^Go to time/ }).hover();
    await page.mouse.move(640, 260);
  };
  const clipMenu = async (name: string, ...path: string[]) => {
    await clip(name).click({ button: "right", position: { x: 30, y: 14 } });
    for (const item of path.slice(0, -1))
      await page.getByRole("menuitem", { name: item, exact: true }).hover();
    await page.getByRole("menuitem", { name: path.at(-1), exact: true }).click();
  };
  const quiet = () => page.mouse.move(640, 260);

  await record(page, "video-editor", [
    {
      title: "Bring in your shots",
      seconds: 4,
      hold: 700,
      run: async () => {
        await page.getByRole("button", { name: "Import media", exact: true }).click();
        await expect(
          page.getByRole("button", { name: "Place on timeline: lisbon-beat.mp3" }),
        ).toBeVisible({ timeout: 30_000 });
        for (const name of shots) {
          await page
            .getByRole("button", { name: `More actions for ${name}.mp4`, exact: true })
            .click();
          await page.getByRole("menuitem", { name: "Add at end of sequence", exact: true }).click();
        }
        await page.getByRole("button", { name: "Go to start", exact: true }).click();
        await page
          .getByRole("button", { name: "More actions for lisbon-beat.mp3", exact: true })
          .click();
        await page.getByRole("menuitem", { name: "Add at playhead", exact: true }).click();
        await page.getByRole("button", { name: "Fit timeline", exact: true }).click();
        await expect(page.locator("[data-timeline-item-id]")).toHaveCount(5);
        await quiet();
      },
    },
    {
      title: "Trim to the best part",
      seconds: 3,
      hold: 500,
      run: async () => {
        // Later shots first, so a trim never moves a shot that is still to come.
        for (const [index, name] of [...shots.entries()].reverse()) {
          await clip(name).click({ position: { x: 30, y: 30 } });
          await seek(index * shotFrames + headFrames);
          await clipMenu(name, "Trim start to playhead");
        }
        await quiet();
      },
    },
    {
      title: "Cut to the beat",
      seconds: 4,
      hold: 1100,
      run: async () => {
        await clipMenu("lisbon-beat", "Audio", "Detect beats");
        await expect(page.getByText(/^Added \d+ beat markers\.$/).first()).toBeVisible({
          timeout: 30_000,
        });
        await clipMenu("lisbon-beat", "Audio", "Sync clips to beats");
        await expect(page.getByText("Synced clips: 4.").first()).toBeVisible();
        await quiet();
      },
    },
    {
      title: "Blend the cuts",
      seconds: 4,
      hold: 1100,
      run: async () => {
        await rail("Effects").click();
        await effectsTab("Transitions").click();
        for (const [name, transition] of [
          ["lisbon-praca", "Light leak burn"],
          ["lisbon-graffiti", "Lens warp zoom"],
          ["lisbon-dance", "Dip to color"],
        ] as const) {
          await clip(name).click({ position: { x: 30, y: 30 } });
          await page.getByRole("button", { name: transition, exact: true }).click();
        }
        await expect(page.locator("[data-transition-id]")).toHaveCount(3);
        // Shots now cut every four seconds; rest on the light leak at the first cut.
        await seek(120);
        await quiet();
      },
    },
    {
      title: "Add a title",
      seconds: 4,
      hold: 1200,
      run: async () => {
        await page.getByRole("button", { name: "Go to start", exact: true }).click();
        await rail("Text").click();
        await page.getByRole("button", { name: "Cinematic", exact: true }).click();
        const inspector = page.locator("#video-editor-tools-panel");
        await inspector.locator("textarea").fill("LISBOA");
        await inspector.locator("textarea").press("Tab");
        await inspector.getByRole("textbox", { name: "Size", exact: true }).fill("260");
        await inspector.getByRole("textbox", { name: "Size", exact: true }).press("Tab");
        await inspector.getByRole("tab", { name: "Animate", exact: true }).click();
        // Letters rise in one by one, then the title blurs away.
        for (const [section, motion] of [
          ["In", "Cascade"],
          ["Out", "Blur out"],
        ] as const) {
          await inspector.getByRole("button", { name: section, exact: true }).click();
          await inspector.getByRole("button", { name: motion, exact: true }).click();
        }
        await seek(45);
        await quiet();
      },
    },
    {
      title: "Grade every shot",
      seconds: 4,
      hold: 1200,
      still: true,
      run: async () => {
        await page.getByRole("button", { name: "Go to start", exact: true }).click();
        await rail("Effects").click();
        await effectsTab("Effects").click();
        await page.getByRole("button", { name: "Add adjustment layer", exact: true }).click();
        await page.getByRole("button", { name: "Fit timeline", exact: true }).click();
        const layer = clip("Adjustment layer");
        const end = (await layer
          .getByRole("button", { name: "Trim clip end", exact: true })
          .boundingBox())!;
        const night = (await clip("lisbon-night").boundingBox())!;
        await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2);
        await page.mouse.down();
        await page.mouse.move(night.x + night.width, end.y + end.height / 2, { steps: 12 });
        await page.mouse.up();
        await page.locator(`[data-gallery-item="preset:${look}"]`).click();
        await page.locator('[data-gallery-item="gpu-vignette"]').click();
        await seek(290);
        await quiet();
      },
    },
    {
      title: "Watch it back",
      seconds: 4,
      hold: 300,
      run: async () => {
        await seek(96);
        await page.getByRole("button", { name: "Play", exact: true }).click();
        await page.waitForTimeout(3800);
        await page.getByRole("button", { name: "Pause", exact: true }).click();
      },
    },
    {
      title: "Export and post",
      seconds: 3,
      hold: 1600,
      run: async () => {
        await page.getByRole("banner").getByRole("button", { name: "Export", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Export", exact: true });
        await expect(dialog).toBeVisible();
        await dialog.getByRole("button", { name: /^End audio at/ }).click();
      },
    },
  ]);
}
