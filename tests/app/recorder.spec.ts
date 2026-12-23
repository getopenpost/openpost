import { expect, test, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

/** A drawn screen and a tone stand in for the browser's picker and devices. */
async function openRecorder(page: Page, options: { denyCamera?: boolean } = {}) {
  const { token } = await registerUser(
    page.request,
    `recorder-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
  );
  await createWorkspace(page.request, token, "Recorder");
  await authenticatePage(page, token);
  await page.addInitScript((denyCamera) => {
    const picture = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const context = canvas.getContext("2d")!;
      let tick = 0;
      setInterval(() => {
        context.fillStyle = tick++ % 2 ? "#b4532a" : "#f4efe7";
        context.fillRect(0, 0, 640, 360);
      }, 50);
      return canvas.captureStream(30);
    };
    navigator.mediaDevices.getDisplayMedia = async () => {
      const stream = picture();
      Object.assign(window, { sharedScreen: stream });
      return stream;
    };
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (constraints?.video) {
        if (denyCamera) throw new DOMException("Permission denied", "NotAllowedError");
        return picture();
      }
      const audio = new AudioContext();
      const destination = audio.createMediaStreamDestination();
      const tone = audio.createOscillator();
      tone.connect(destination);
      tone.start();
      return destination.stream;
    };
  }, options.denyCamera ?? false);
  await page.goto("/record");
  await expect(page.getByRole("button", { name: "Start recording", exact: true })).toBeVisible({
    timeout: 30000,
  });
}

test.describe("recorder", () => {
  test("previews the screen, guards a recording and saves when the browser stops sharing", async ({
    page,
  }) => {
    await openRecorder(page);
    await page.getByRole("button", { name: "Choose what to share", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Preview", exact: true }).locator("video"),
    ).toBeVisible();
    await page.getByRole("button", { name: "Start recording", exact: true }).click();
    await expect(page.getByRole("status", { name: /^Starting in/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop and save", exact: true })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByRole("timer")).toHaveText("00:02", { timeout: 10000 });

    await page.getByRole("link", { name: "Back to Studio" }).click();
    await page.getByRole("button", { name: "Keep recording", exact: true }).click();
    await expect(page).toHaveURL(/\/record/);
    await expect(page.getByRole("button", { name: "Stop and save", exact: true })).toBeVisible();

    // The browser ends a share by itself: the track stops and only then tells the page.
    await page.evaluate(() => {
      const { sharedScreen } = window as unknown as { sharedScreen: MediaStream };
      const [track] = sharedScreen.getVideoTracks();
      track.stop();
      track.dispatchEvent(new Event("ended"));
    });
    await expect(page.getByText("Saved to OpenPost", { exact: true })).toBeVisible({
      timeout: 30000,
    });
    await expect(page.getByRole("link", { name: "Open video editor", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Record again", exact: true }).click();
    await expect(page.getByRole("button", { name: "Start recording", exact: true })).toBeVisible();
  });

  test("a blocked camera says what to change and leaves the rest usable", async ({ page }) => {
    await openRecorder(page, { denyCamera: true });
    await page.getByRole("switch", { name: "Camera", exact: true }).click();
    const camera = page.getByRole("group", { name: "Camera", exact: true });
    await expect(camera.getByText(/Click the icon left of the address/)).toBeVisible();
    await expect(camera.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start recording", exact: true })).toBeEnabled();
  });
});
