import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";

import { renderMobileGallery } from "./render-mobile-gallery.mjs";

async function writeSolidPng(file, width, height, background) {
  await sharp({
    create: { width, height, channels: 4, background },
  })
    .png()
    .toFile(file);
}

test("renders standalone transparent framed phone WebPs alongside gallery and preview PNGs", async () => {
  const work = await mkdtemp(path.join(tmpdir(), "openpost-mobile-gallery-"));
  const input = path.join(work, "input");
  const output = path.join(work, "output");
  try {
    await mkdir(input, { recursive: true });

    // Matches the iPhone 17 capture aspect ratio (1206x2622 -> 640x1368 framed at 2x).
    const sourceWidth = 603;
    const sourceHeight = 1311;
    const fixtures = [
      ["today", "today", { r: 210, g: 90, b: 40, alpha: 1 }],
      ["calendar", "calendar", { r: 60, g: 130, b: 190, alpha: 1 }],
      ["inbox-preview", "inbox", { r: 70, g: 160, b: 95, alpha: 1 }],
      ["analytics", "analytics", { r: 155, g: 95, b: 185, alpha: 1 }],
    ];
    for (const scheme of ["light", "dark"]) {
      for (const [name, , color] of fixtures) {
        const tinted =
          scheme === "dark"
            ? {
                r: Math.round(color.r * 0.45),
                g: Math.round(color.g * 0.45),
                b: Math.round(color.b * 0.45),
                alpha: 1,
              }
            : color;
        await writeSolidPng(
          path.join(input, `${name}-${scheme}.png`),
          sourceWidth,
          sourceHeight,
          tinted,
        );
      }
    }

    await renderMobileGallery({ input, output });

    for (const scheme of ["light", "dark"]) {
      assert.equal(existsSync(path.join(output, `mobile-gallery-${scheme}.png`)), true);
      assert.equal(existsSync(path.join(output, `mobile-preview-${scheme}.png`)), true);

      for (const [, slug, color] of fixtures) {
        const file = path.join(output, `mobile-phone-${slug}-${scheme}.webp`);
        assert.equal(existsSync(file), true, `missing ${path.basename(file)}`);
        const image = sharp(file);
        const meta = await image.metadata();
        assert.equal(meta.format, "webp");
        assert.equal(meta.width, 640);
        assert.equal(meta.height, 1368);
        assert.equal(meta.hasAlpha, true);

        const { data, info } = await image
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        const pixel = (x, y) => {
          const offset = (y * info.width + x) * 4;
          return [data[offset], data[offset + 1], data[offset + 2], data[offset + 3]];
        };
        // Corners outside the rounded frame stay transparent (no shadow or label).
        assert.equal(pixel(0, 0)[3], 0, `${slug}-${scheme} top-left should be transparent`);
        assert.equal(
          pixel(info.width - 1, 0)[3],
          0,
          `${slug}-${scheme} top-right should be transparent`,
        );
        assert.equal(
          pixel(0, info.height - 1)[3],
          0,
          `${slug}-${scheme} bottom-left should be transparent`,
        );
        assert.equal(
          pixel(info.width - 1, info.height - 1)[3],
          0,
          `${slug}-${scheme} bottom-right should be transparent`,
        );

        // Screen center is opaque and reflects the right source screen.
        const center = pixel(Math.floor(info.width / 2), Math.floor(info.height / 2));
        const expected =
          scheme === "dark"
            ? [Math.round(color.r * 0.45), Math.round(color.g * 0.45), Math.round(color.b * 0.45)]
            : [color.r, color.g, color.b];
        assert.equal(center[3], 255);
        for (let channel = 0; channel < 3; channel += 1) {
          assert.ok(
            Math.abs(center[channel] - expected[channel]) <= 12,
            `${slug}-${scheme} channel ${channel}: got ${center[channel]}, expected ~${expected[channel]}`,
          );
        }
      }
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("inbox gallery mode writes only inbox galleries and leaves standalone phones untouched", async () => {
  const work = await mkdtemp(path.join(tmpdir(), "openpost-mobile-inbox-gallery-"));
  const input = path.join(work, "input");
  const output = path.join(work, "output");
  try {
    await mkdir(input, { recursive: true });
    const names = ["inbox", "chat", "comments", "comment", "mention", "review", "media"];
    for (const scheme of ["light", "dark"]) {
      for (const name of names) {
        await writeSolidPng(path.join(input, `${name}-${scheme}.png`), 300, 650, {
          r: 230,
          g: 225,
          b: 220,
          alpha: 1,
        });
      }
    }

    await renderMobileGallery({ input, output, inbox: true });

    for (const scheme of ["light", "dark"]) {
      assert.equal(existsSync(path.join(output, `mobile-inbox-gallery-${scheme}.png`)), true);
      assert.equal(existsSync(path.join(output, `mobile-preview-${scheme}.png`)), false);
      assert.equal(existsSync(path.join(output, `mobile-phone-inbox-${scheme}.webp`)), false);
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
