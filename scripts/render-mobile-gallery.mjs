import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";

const root = fileURLToPath(new URL("../", import.meta.url));
const scale = 2;
const phoneWidth = 320;
const gutter = 36;
const rim = 5;
const radius = 46;
const webpOptions = { quality: 84, alphaQuality: 95, effort: 5 };

export const MOBILE_GALLERY_SCREENS = [
  ["today", "Today", "today"],
  ["calendar", "Posts", "calendar"],
  ["inbox-preview", "Inbox", "inbox"],
  ["analytics", "Analytics", "analytics"],
];

const inboxScreens = [
  ["inbox", "Chats"],
  ["chat", "Conversation"],
  ["comments", "Comments"],
  ["comment", "Public reply"],
  ["mention", "Incoming mention"],
  ["review", "Business review"],
  ["media", "Media"],
];

let fontRegistered = false;

export async function renderMobileGallery({
  input = resolve("apps/mobile/artifacts/screenshots"),
  output = resolve(root, "assets/screenshots"),
  inbox = false,
} = {}) {
  const screens = inbox ? inboxScreens : MOBILE_GALLERY_SCREENS;
  const width = screens.length * (phoneWidth + gutter) + gutter;
  const labelHeight = inbox ? 64 : 56;

  if (!fontRegistered) {
    GlobalFonts.registerFromPath(
      resolve(root, "assets/brand/fonts/Geist-SemiBold.ttf"),
      "OpenPostGallery",
    );
    fontRegistered = true;
  }
  await mkdir(output, { recursive: true });

  for (const scheme of ["light", "dark"]) {
    const dark = scheme === "dark";
    const captures = screens.map(([name]) => resolve(input, `${name}-${scheme}.png`));
    const first = await loadImage(captures[0]);
    const { width: sourceWidth, height: sourceHeight } = first;
    const screenWidth = phoneWidth - rim * 2;
    const screenHeight = Math.round((sourceHeight / sourceWidth) * screenWidth);
    const phoneHeight = screenHeight + rim * 2;
    const height = phoneHeight + labelHeight + gutter * 2;
    const gallery = createCanvas(width * scale, height * scale);
    const context = gallery.getContext("2d");
    context.scale(scale, scale);
    context.textAlign = "center";
    context.fillStyle = dark ? "#ede9e5" : "#24201c";

    for (const [index, [name, label, slug]] of screens.entries()) {
      const left = gutter + index * (phoneWidth + gutter);
      const top = gutter + labelHeight;
      context.font = inbox ? "20px OpenPostGallery" : "24px OpenPostGallery";
      context.fillText(label, left + phoneWidth / 2, gutter + 22);
      if (inbox) {
        context.font = "12px OpenPostGallery";
        context.fillText("Sample data", left + phoneWidth / 2, gutter + 42);
      }

      const capture = index === 0 ? first : await loadImage(captures[index]);
      if (capture.width !== sourceWidth || capture.height !== sourceHeight) {
        throw new Error(`Inconsistent viewport: ${name}-${scheme}`);
      }
      const phone = createCanvas(phoneWidth * scale, phoneHeight * scale);
      const frame = phone.getContext("2d");
      frame.scale(scale, scale);
      const edge = frame.createLinearGradient(0, 0, phoneWidth, phoneHeight);
      edge.addColorStop(0, "#bdbdbf");
      edge.addColorStop(0.18, "#575759");
      edge.addColorStop(0.65, "#98999b");
      edge.addColorStop(1, "#454549");
      frame.beginPath();
      frame.roundRect(0, 0, phoneWidth, phoneHeight, radius);
      frame.fillStyle = edge;
      frame.fill();
      frame.beginPath();
      frame.roundRect(1.5, 1.5, phoneWidth - 3, phoneHeight - 3, radius - 1.5);
      frame.fillStyle = dark ? "#09090a" : "#29292b";
      frame.fill();
      frame.beginPath();
      frame.roundRect(rim, rim, screenWidth, screenHeight, radius - rim);
      frame.clip();
      frame.drawImage(capture, rim, rim, screenWidth, screenHeight);
      if (!inbox) {
        const phonePng = await phone.encode("png");
        if (name === "calendar") {
          await writeFile(resolve(output, `mobile-preview-${scheme}.png`), phonePng);
        }
        const phoneWebp = await sharp(phonePng).webp(webpOptions).toBuffer();
        await writeFile(resolve(output, `mobile-phone-${slug}-${scheme}.webp`), phoneWebp);
      }
      context.save();
      context.shadowColor = dark ? "rgba(0,0,0,.32)" : "rgba(48,31,18,.14)";
      context.shadowOffsetY = 7 * scale;
      context.shadowBlur = 15 * scale;
      context.beginPath();
      context.roundRect(left + 1, top + 1, phoneWidth - 2, phoneHeight - 2, radius);
      context.fillStyle = "#282828";
      context.fill();
      context.restore();
      context.drawImage(phone, left, top, phoneWidth, phoneHeight);
    }
    await writeFile(
      resolve(output, `mobile-${inbox ? "inbox-" : ""}gallery-${scheme}.png`),
      await gallery.encode("png"),
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await renderMobileGallery({
    input: resolve(process.argv[2] ?? "apps/mobile/artifacts/screenshots"),
    output: resolve(root, "assets/screenshots"),
    inbox: process.argv.includes("--inbox"),
  });
  console.log("Rendered labelled phone screenshots in assets/screenshots.");
}
