import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, expectPostText, registerUser } from "./helpers";

// Chromium's own fake microphone: a beep every second, and no permission dialog.
test.use({
  permissions: ["microphone"],
  launchOptions: {
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
});

const SAID = "The new kiln is running.";

declare global {
  interface Window {
    finishDownload?: () => void;
  }
}

/** Stands in for the two transcription workers. The model arrives when a test says so. */
async function fakeSpeechModel(page: Page) {
  await page.addInitScript((said) => {
    const RealWorker = window.Worker;
    class SpeechWorker extends EventTarget {
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor(private readonly decodes: boolean) {
        super();
      }
      private send(data: unknown) {
        const event = new MessageEvent("message", { data });
        this.dispatchEvent(event);
        this.onmessage?.(event);
      }
      postMessage(message: { type: string }) {
        if (message.type !== "init") return;
        if (this.decodes) return void setTimeout(() => this.send({ type: "audio-ready" }));
        const event = { stage: "downloading", progress: 0.2, receivedBytes: 20_000_000 };
        this.send({ type: "progress", event });
        window.finishDownload = () => {
          this.send({ type: "progress", event: { stage: "preparing", progress: 0 } });
          this.send({ type: "runtime", info: { language: "en" } });
          const words = `Um, ${said}`.split(" ").map((text, index) => ({
            text,
            start: index * 0.4,
            end: index * 0.4 + 0.3,
          }));
          this.send({ type: "segment", segment: { text: said, start: 0, end: 3, words } });
          this.send({ type: "done" });
        };
      }
      terminate() {}
    }
    // The page constructs these with `new`, so the stand-in has to be a constructor too.
    window.Worker = function (url: string | URL, options?: WorkerOptions) {
      const speech = /(whisper|decoder)\.worker/.exec(String(url));
      return speech ? new SpeechWorker(speech[1] === "decoder") : new RealWorker(url, options);
    } as unknown as typeof Worker;
  }, SAID);
}

async function openAs(page: Page, request: APIRequestContext, name: string) {
  const auth = await registerUser(request, `voice-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, name);
  await authenticatePage(page, auth.token);
}

const keptRecordings = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const opening = indexedDB.open("openpost-voice-notes");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const counting = opening.result
            .transaction("recordings")
            .objectStore("recordings")
            .count();
          counting.onsuccess = () => {
            opening.result.close();
            resolve(counting.result);
          };
        };
      }),
  );

test("says a post out loud and undoes it as one step", async ({ page, request }) => {
  await fakeSpeechModel(page);
  await openAs(page, request, "Say a post");
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Post text", exact: true });
  await editor.fill("Kiln notes:");
  await expect(page).toHaveURL(/\/publications\//);
  await editor.press("ControlOrMeta+End");

  await page.getByRole("button", { name: "Say it", exact: true }).click();
  const voice = page.getByTestId("voice-bar");
  await expect(voice.getByText(/^0:0[2-9]$/)).toBeVisible();
  await page.keyboard.press("Space");
  await expect(voice).toContainText("stays on this device");
  await voice.getByRole("button", { name: "Download", exact: true }).click();
  await expect(voice.getByRole("progressbar")).toBeVisible();
  await page.evaluate(() => window.finishDownload?.());

  await expect(voice).toHaveCount(0);
  await expectPostText(editor, `Kiln notes: ${SAID}`);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(SAID);
  await expect(page.getByRole("toolbar", { name: "Rewrite", exact: true })).toHaveCount(0);
  // The sound leaves the browser once the post is saved.
  await expect.poll(() => keptRecordings(page)).toBe(0);
  await editor.press("ControlOrMeta+z");
  await expectPostText(editor, "Kiln notes:");
});

test("keeps a recording through a reload and lets Escape throw one away", async ({
  page,
  request,
}) => {
  await fakeSpeechModel(page);
  await openAs(page, request, "Say a note");
  await page.goto("/analytics");
  await expect(page.locator("h1").first()).toBeVisible();
  // The test browser reports Windows, whose shortcuts use Control.
  const note = page.getByTestId("quick-note");
  // The shell listens for shortcuts a moment after its page shows.
  const open = (keys: string) =>
    expect(async () => {
      if (!(await note.isVisible())) await page.keyboard.press(keys);
      await expect(note).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
  await open("Control+Alt+v");
  const voice = note.getByTestId("voice-bar");
  await expect(voice.getByText(/^0:0[2-9]$/)).toBeVisible();
  await page.reload();

  await expect(page.locator("h1").first()).toBeVisible();
  await open("Control+Alt+n");
  await voice.getByRole("button", { name: "Write it down", exact: true }).click();
  await voice.getByRole("button", { name: "Download", exact: true }).click();
  await expect(voice.getByRole("progressbar")).toBeVisible();
  await page.evaluate(() => window.finishDownload?.());
  await expect(note.getByRole("textbox")).toHaveValue(SAID);

  await note.getByRole("button", { name: "Say it", exact: true }).click();
  await expect(voice).toHaveAttribute("data-phase", "listening");
  await page.keyboard.press("Escape");
  await expect(voice).toHaveCount(0);
  await expect(note.getByRole("textbox")).toHaveValue(SAID);
});

test("says how to allow a blocked microphone", async ({ page, request }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
  });
  await openAs(page, request, "Blocked microphone");
  await page.goto("/");
  await page.getByRole("button", { name: "Say it", exact: true }).click();
  const voice = page.getByTestId("voice-bar");
  await expect(voice).toHaveAttribute("data-phase", "blocked");
  await expect(voice).toContainText("allow it");
  await expect(voice.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
});

test("downloads the recorder and the speech engine on the first press", async ({
  page,
  request,
}) => {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(5000));
  await openAs(page, request, "Quiet composer");
  const scripts = () =>
    page.evaluate(
      () =>
        performance.getEntriesByType("resource").filter((e) => /\.js(\?|$)/.test(e.name)).length,
    );
  await page.goto("/");
  const say = page.getByRole("button", { name: "Say it", exact: true });
  await expect(say).toBeVisible();
  // The app fetches its dialogs in quiet moments. Count once the last of them has arrived.
  let before = 0;
  await expect(async () => {
    const earlier = before;
    before = await scripts();
    expect(before).toBe(earlier);
  }).toPass({ intervals: [1500], timeout: 20_000 });
  await say.hover();
  expect(await scripts()).toBe(before);
  await say.click();
  await expect(page.getByTestId("voice-bar")).toBeVisible();
  expect(await scripts()).toBeGreaterThan(before);
});
