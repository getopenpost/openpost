import { test, type APIRequestContext, type Page } from "@playwright/test";

import { Film, filmViewport, type FilmOptions } from "./film";
import { trackedLinks } from "./films/tracked-links";
import { soloFounderLoop } from "./films/solo-founder-loop";
import { externalCommentsInbox } from "./films/external-comments-inbox";
import { youtubeChannelAnalytics } from "./films/youtube-channel-analytics";

export type FilmScript = Omit<FilmOptions, "name"> & {
  name: string;
  /** Prepares data and the first screen with the real clock. Nothing is recorded. */
  setup: (context: { page: Page; request: APIRequestContext }) => Promise<void>;
  /** The recorded part. Every Film call advances the picture. */
  play: (film: Film) => Promise<void>;
};

const films = [trackedLinks, soloFounderLoop, externalCommentsInbox, youtubeChannelAnalytics];

// Opt-in announcement videos, not tests. Run `bun run capture:film -- <name>`.
test.skip(process.env.OPENPOST_CAPTURE_FILMS !== "1", "Run bun run capture:film.");
test.setTimeout(900_000);

for (const script of films) {
  test(script.name, async ({ browser, request, baseURL }) => {
    const context = await browser.newContext({
      baseURL,
      ...filmViewport(script),
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await script.setup({ page, request });
    await page.evaluate(() => document.fonts.ready);
    const recorder = new Film(page, script);
    await recorder.start();
    await script.play(recorder);
    await recorder.render();
    await context.close();
    if (errors.length) throw new Error(`Page errors while filming:\n${errors.join("\n")}`);
  });
}
