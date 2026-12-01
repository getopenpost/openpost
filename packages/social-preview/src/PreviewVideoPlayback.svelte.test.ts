import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-svelte";
import { commands, page, userEvent } from "vitest/browser";
import SocialPreview from "./SocialPreview.svelte";
import {
  createPreviewModel,
  type PreviewFormat,
  type PreviewMedia,
  type PreviewPlatform,
} from "./model";

declare module "vitest/browser" {
  interface BrowserCommands {
    setCoarsePointer(coarse: boolean): Promise<void>;
    setForcedColors(forced: boolean): Promise<void>;
  }
}

// Real decoding is not the point of these tests (the arm64 Chromium used in
// CI containers has no H.264 decoder), so the media element's playback state
// is replaced by an in-memory model that follows the HTML media rules where
// they matter here: `paused` flips synchronously inside play(), the promise
// settles later (or never), `play` and `pause` events arrive asynchronously,
// pause() and load() reject a pending play() with AbortError, a failed source
// sets `error` and makes play() reject until load() is called, and `played`
// only records ranges once playback has really started.
interface Fake {
  paused: boolean;
  ended: boolean;
  currentTime: number;
  error: MediaError | null;
  ranges: Array<[number, number]>;
  pending: { resolve: () => void; reject: (reason: DOMException) => void } | null;
  ticker: ReturnType<typeof setInterval> | undefined;
}
const fakes = new WeakMap<HTMLMediaElement, Fake>();
const tickers = new Set<ReturnType<typeof setInterval>>();
const fake = (element: HTMLMediaElement) => {
  let state = fakes.get(element);
  if (!state) {
    state = {
      paused: true,
      ended: false,
      currentTime: 0,
      error: null,
      ranges: [],
      pending: null,
      ticker: undefined,
    };
    fakes.set(element, state);
  }
  return state;
};
const fire = (element: Element, type: string) => element.dispatchEvent(new Event(type));
const fireLater = (element: Element, type: string) => queueMicrotask(() => fire(element, type));

// What the next play() does: start playing, never settle, be refused for a
// reason that leaves the element paused, or return a promise only the test
// settles (an old attempt whose rejection arrives late).
type Outcome = "start" | "hang" | "detached" | DOMException;
let outcome: Outcome = "start";
let readyState = 4;
interface Calls {
  play: HTMLMediaElement[];
  pause: HTMLMediaElement[];
  load: HTMLMediaElement[];
  log: string[];
  seeks: Array<{ element: HTMLMediaElement; time: number }>;
  detached: Array<(reason: DOMException) => void>;
}
const calls: Calls = { play: [], pause: [], load: [], log: [], seeks: [], detached: [] };

function stopTicker(state: Fake) {
  if (state.ticker) {
    clearInterval(state.ticker);
    tickers.delete(state.ticker);
    state.ticker = undefined;
  }
}
function startPlayback(element: HTMLMediaElement) {
  const state = fake(element);
  state.ranges.push([state.currentTime, state.currentTime]);
  state.ticker = setInterval(() => {
    state.currentTime += 0.05;
    state.ranges[state.ranges.length - 1][1] = state.currentTime;
    fire(element, "timeupdate");
  }, 50);
  tickers.add(state.ticker);
  fire(element, "playing");
}
/** Lets a play() that was left hanging begin playback. */
function settle(element: HTMLMediaElement) {
  const state = fake(element);
  const pending = state.pending;
  if (!pending) return;
  state.pending = null;
  startPlayback(element);
  pending.resolve();
}
/** The video reached its end. */
function finish(element: HTMLMediaElement) {
  const state = fake(element);
  state.paused = true;
  stopTicker(state);
  fireLater(element, "pause");
  fireLater(element, "ended");
}
/** The source failed to load or decode. */
function failSource(element: HTMLMediaElement) {
  const state = fake(element);
  state.error = {
    code: 4,
    message: "The source failed.",
    MEDIA_ERR_ABORTED: 1,
    MEDIA_ERR_NETWORK: 2,
    MEDIA_ERR_DECODE: 3,
    MEDIA_ERR_SRC_NOT_SUPPORTED: 4,
  };
  stopTicker(state);
  const pending = state.pending;
  state.pending = null;
  pending?.reject(new DOMException("The source failed.", "NotSupportedError"));
  fireLater(element, "error");
}
const loadMetadata = (element: HTMLMediaElement) => fire(element, "loadedmetadata");

beforeEach(async () => {
  await commands.setCoarsePointer(false);
  await commands.setForcedColors(false);
  outcome = "start";
  readyState = 4;
  calls.play.length = 0;
  calls.pause.length = 0;
  calls.load.length = 0;
  calls.log.length = 0;
  calls.seeks.length = 0;
  calls.detached.length = 0;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
    function (this: HTMLMediaElement) {
      calls.play.push(this);
      calls.log.push("play");
      const state = fake(this);
      if (state.error) {
        return Promise.reject(new DOMException("No supported source.", "NotSupportedError"));
      }
      if (outcome instanceof DOMException) return Promise.reject(outcome);
      state.paused = false;
      state.ended = false;
      queueMicrotask(() => {
        if (!fake(this).paused) fire(this, "play");
      });
      if (outcome === "detached") {
        return new Promise<void>((_resolve, reject) => {
          calls.detached.push(reject);
          queueMicrotask(() => startPlayback(this));
        });
      }
      return new Promise<void>((resolve, reject) => {
        state.pending = { resolve, reject };
        if (outcome === "start") queueMicrotask(() => settle(this));
      });
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
    function (this: HTMLMediaElement) {
      calls.pause.push(this);
      calls.log.push("pause");
      const state = fake(this);
      if (state.paused) return;
      state.paused = true;
      stopTicker(state);
      const pending = state.pending;
      state.pending = null;
      pending?.reject(
        new DOMException("The play() request was interrupted by a call to pause().", "AbortError"),
      );
      fireLater(this, "pause");
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(
    function (this: HTMLMediaElement) {
      calls.load.push(this);
      calls.log.push("load");
      const state = fake(this);
      stopTicker(state);
      const pending = state.pending;
      state.pending = null;
      pending?.reject(new DOMException("The load was restarted.", "AbortError"));
      // load() pauses silently: there is no pause event.
      Object.assign(state, { paused: true, ended: false, currentTime: 0, error: null, ranges: [] });
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(
    function (this: HTMLMediaElement) {
      return fake(this).paused;
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "ended", "get").mockImplementation(
    function (this: HTMLMediaElement) {
      return fake(this).ended;
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "error", "get").mockImplementation(
    function (this: HTMLMediaElement) {
      return fake(this).error;
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(() => readyState);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(12);
  vi.spyOn(HTMLMediaElement.prototype, "played", "get").mockImplementation(
    function (this: HTMLMediaElement): TimeRanges {
      const ranges = fake(this).ranges;
      return {
        get length() {
          return ranges.length;
        },
        start: (index: number) => ranges[index][0],
        end: (index: number) => ranges[index][1],
      };
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(
    function (this: HTMLMediaElement) {
      return fake(this).currentTime;
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation(function (
    this: HTMLMediaElement,
    time: number,
  ) {
    calls.seeks.push({ element: this, time });
    fake(this).currentTime = time;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const ticker of tickers) clearInterval(ticker);
  tickers.clear();
  document.documentElement.removeAttribute("dir");
  window.scrollTo(0, 0);
  await commands.setCoarsePointer(false);
  await commands.setForcedColors(false);
  await page.viewport(414, 896);
});

const labels = {
  playLabel: "Play video",
  pauseLabel: "Pause",
  errorLabel: "This video could not be played.",
};
const longError =
  "This video could not be played. Check your connection, then try again or open the post in another browser.";
const videoSrc = "data:video/mp4;base64,";
const clip = (id: string, extra: Partial<PreviewMedia> = {}): PreviewMedia => ({
  id,
  kind: "video",
  src: `${videoSrc}${id}`,
  alt: `Clip ${id}`,
  durationLabel: "0:12",
  ...extra,
});
const wide = (id: string) => clip(id, { aspectRatio: 16 / 9 });
const photo = (id: string): PreviewMedia => ({
  id,
  kind: "image",
  src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='500'%3E%3Crect width='400' height='500' fill='teal'/%3E%3C/svg%3E",
  alt: `Photo ${id}`,
});
const model = (
  platform: PreviewPlatform,
  format: PreviewFormat | undefined,
  media: PreviewMedia[],
) => createPreviewModel({ platform, format, media });
// SAFETY: every clip in these models renders as a <video> element.
const videoByLabel = (
  screen: { getByLabelText: (label: string) => { element: () => Element } },
  label: string,
) => screen.getByLabelText(label).element() as HTMLVideoElement;
const videoOf = (
  screen: { getByLabelText: (label: string) => { element: () => Element } },
  id: string,
) => videoByLabel(screen, `Clip ${id}`);
const rectOf = (element: Element) => element.getBoundingClientRect();
const overlaps = (a: Element, b: Element) => {
  const first = rectOf(a);
  const second = rectOf(b);
  return (
    first.left < second.right &&
    second.left < first.right &&
    first.top < second.bottom &&
    second.top < first.bottom
  );
};
const centerOf = (element: Element) => {
  const box = rectOf(element);
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};
const topElementAtCenter = (element: Element) => {
  const { x, y } = centerOf(element);
  return document.elementFromPoint(x, y);
};
const phone = () => page.viewport(390, 844);
// A click that runs its handlers synchronously, so several can share one task.
const domClick = (element: Element) =>
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
async function coarsePointer() {
  await commands.setCoarsePointer(true);
  expect(matchMedia("(pointer: coarse)").matches).toBe(true);
}
const play = (screen: ReturnType<typeof render>) =>
  screen.getByRole("button", { name: "Play video" });
const pause = (screen: ReturnType<typeof render>) => screen.getByRole("button", { name: "Pause" });

describe("opt-in off", () => {
  it("keeps the decorative play icon and adds no control", async () => {
    const screen = render(SocialPreview, { model: model("x", "post", [clip("a")]) });
    await expect.element(screen.getByLabelText("Clip a")).toBeVisible();
    const tile = videoOf(screen, "a").parentElement!;
    expect(
      [...tile.children].map(
        (child) => child.tagName + "." + child.className.replace(/svelte-\w+/gu, "").trim(),
      ),
    ).toEqual(["VIDEO.", "SPAN.video-play", "SPAN.duration"]);
    expect(tile.querySelector(".video-play")?.getAttribute("aria-hidden")).toBe("true");
    expect(tile.querySelector("button")).toBeNull();
    expect(videoOf(screen, "a").muted).toBe(true);
  });

  it("adds no control to a vertical player", async () => {
    const screen = render(SocialPreview, { model: model("instagram", "reel", [clip("a")]) });
    await expect.element(screen.getByLabelText("Clip a")).toBeVisible();
    await expect.element(play(screen)).not.toBeInTheDocument();
    expect(screen.container.querySelector(".center-play")).not.toBeNull();
  });

  it("keeps the YouTube player's decorative play icon and the badge's physical corner", async () => {
    document.documentElement.dir = "rtl";
    const screen = render(SocialPreview, { model: model("youtube", "video", [clip("a")]) });
    await expect.element(screen.getByLabelText("Clip a")).toBeVisible();
    expect(screen.container.querySelector(".player-controls .play-button")).not.toBeNull();
    const tile = videoOf(screen, "a").parentElement!;
    const badge = tile.querySelector(".duration")!;
    expect(rectOf(badge).right).toBeGreaterThan(rectOf(tile).right - 30);
  });
});

describe("video sizing", () => {
  // The video element is rendered by a child component, so its tile styles must still reach it.
  it.each([
    ["off", undefined],
    ["on", labels],
  ] as const)(
    "keeps today's fit inside its tile with playback %s",
    async (_name, playableVideo) => {
      const single = render(SocialPreview, {
        model: model("x", "post", [clip("s")]),
        playableVideo,
      });
      await expect.element(single.getByLabelText("Clip s")).toBeVisible();
      const singleVideo = videoOf(single, "s");
      expect(getComputedStyle(singleVideo).objectFit).toBe("contain");
      expect(singleVideo.getBoundingClientRect().width).toBe(
        singleVideo.parentElement!.getBoundingClientRect().width,
      );
      single.unmount();
      const grid = render(SocialPreview, {
        model: model("x", "post", [clip("g1"), clip("g2")]),
        playableVideo,
      });
      await expect.element(grid.getByLabelText("Clip g1")).toBeVisible();
      const gridVideo = videoOf(grid, "g1");
      expect(getComputedStyle(gridVideo).objectFit).toBe("cover");
      expect(gridVideo.getBoundingClientRect().height).toBe(
        gridVideo.parentElement!.getBoundingClientRect().height,
      );
    },
  );
});

describe("opt-in on", () => {
  it.each([
    ["a landscape video", "x", "post"],
    ["a Reel", "instagram", "reel"],
    ["a Story", "instagram", "story"],
    ["a YouTube Short", "youtube", "short"],
    ["a TikTok video", "tiktok", "video"],
    ["a YouTube video", "youtube", "video"],
    ["a carousel video", "threads", "post"],
  ] as const)(
    "offers a labelled button for %s and drops the decorative icon",
    async (_name, platform, format) => {
      const screen = render(SocialPreview, {
        model: model(platform, format, [clip("a")]),
        playableVideo: labels,
      });
      const button = play(screen);
      await expect.element(button).toBeVisible();
      expect(button.element().tagName).toBe("BUTTON");
      expect(button.element().getAttribute("type")).toBe("button");
      expect(screen.container.querySelector(".video-play, .center-play")).toBeNull();
    },
  );

  it("offers no control for images", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [photo("a")]),
      playableVideo: labels,
    });
    await expect.element(screen.getByRole("img", { name: "Photo a" })).toBeVisible();
    await expect.element(play(screen)).not.toBeInTheDocument();
  });

  it("offers one control per video in a grid and none for images beside them", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a"), photo("b"), clip("c")]),
      playableVideo: labels,
    });
    await expect.element(play(screen).first()).toBeVisible();
    expect(play(screen).elements()).toHaveLength(2);
  });

  it("leaves the tile that stands for more media a still frame", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [
        photo("a"),
        photo("b"),
        photo("c"),
        clip("last"),
        photo("e"),
        photo("f"),
      ]),
      playableVideo: labels,
    });
    await expect.element(screen.getByLabelText("Clip last")).toBeVisible();
    await expect.element(screen.getByText("+2")).toBeVisible();
    await expect.element(play(screen)).not.toBeInTheDocument();
    expect(videoOf(screen, "last").parentElement!.querySelector(".video-play")).not.toBeNull();
  });

  it("uses English defaults when the host supplies no labels", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: {},
    });
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
  });

  it("uses the host's labels", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: {
        playLabel: "Přehrát video",
        pauseLabel: "Pozastavit",
        errorLabel: "Nepodařilo se.",
      },
    });
    await screen.getByRole("button", { name: "Přehrát video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pozastavit" })).toBeVisible();
  });

  it("removes the YouTube player's fake play icon and keeps its time and settings", async () => {
    const screen = render(SocialPreview, {
      model: model("youtube", "video", [clip("a")]),
      playableVideo: labels,
    });
    await expect.element(play(screen)).toBeVisible();
    const bar = screen.container.querySelector(".player-controls")!;
    expect(bar.querySelector(".play-button")).toBeNull();
    expect(bar.textContent).toContain("0:00 / 0:12");
    expect(bar.querySelectorAll("svg").length).toBe(2);
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(bar.querySelector(".play-button")).toBeNull();
  });
});

describe("playback", () => {
  it("plays with sound on press and pauses on the next press", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    expect(calls.play).toHaveLength(0);
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(calls.play).toEqual([video]);
    expect(video.muted).toBe(false);
    await pause(screen).click();
    await expect.element(play(screen)).toBeVisible();
    expect(calls.pause).toEqual([video]);
  });

  it("does not preload more than metadata or start by itself", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await expect.element(play(screen)).toBeVisible();
    expect(video.autoplay).toBe(false);
    expect(video.getAttribute("preload")).toBe("metadata");
    expect(calls.play).toHaveLength(0);
  });

  it("returns to paused with a short alert when play() is refused, then recovers", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    outcome = new DOMException("blocked", "NotAllowedError");
    await play(screen).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent(labels.errorLabel);
    await expect.element(play(screen)).toBeVisible();
    expect(videoOf(screen, "a").paused).toBe(true);
    outcome = "start";
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("does not report an interrupted play() as a failure", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    outcome = "hang";
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await pause(screen).click();
    await expect.element(play(screen)).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("ignores a late rejection from an earlier press once a newer one is playing", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    outcome = "detached";
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await pause(screen).click();
    await expect.element(play(screen)).toBeVisible();
    outcome = "start";
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    calls.detached[0](new DOMException("The source failed.", "NotSupportedError"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(pause(screen)).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    expect(videoOf(screen, "a").paused).toBe(false);
  });

  it("resets when playback ends so the video can be played again", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a")]),
      playableVideo: labels,
    });
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    finish(videoOf(screen, "a"));
    await expect.element(play(screen)).toBeVisible();
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(calls.play).toHaveLength(2);
  });

  it("pauses another playing video when a video starts, also in another preview", async () => {
    const first = render(SocialPreview, {
      model: model("x", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    await play(first).first().click();
    await expect.element(pause(first)).toBeVisible();
    await play(first).click();
    await expect.element(pause(first)).toBeVisible();
    expect(pause(first).elements()).toHaveLength(1);
    expect(videoOf(first, "a").paused).toBe(true);
    expect(videoOf(first, "b").paused).toBe(false);
    const second = render(SocialPreview, {
      model: model("instagram", "reel", [clip("c")]),
      playableVideo: labels,
    });
    await page.elementLocator(second.container).getByRole("button", { name: "Play video" }).click();
    await expect
      .element(page.elementLocator(second.container).getByRole("button", { name: "Pause" }))
      .toBeVisible();
    expect(videoOf(first, "b").paused).toBe(true);
    expect(videoOf(second, "c").paused).toBe(false);
    expect(pause(first).elements()).toHaveLength(1);
  });

  it("pauses a video whose play() is still pending when another one starts in the same task", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    await expect.element(play(screen).first()).toBeVisible();
    outcome = "hang";
    const [first, second] = play(screen).elements();
    // Both presses run before any microtask, so no `play` event has been delivered yet:
    // the first video must already be registered as the one that is starting.
    domClick(first);
    domClick(second);
    expect(videoOf(screen, "a").paused).toBe(true);
    expect(videoOf(screen, "b").paused).toBe(false);
  });

  it("stops the video when the carousel moves to another slide", async () => {
    const screen = render(SocialPreview, {
      model: model("threads", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    const first = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await screen.getByRole("button", { name: "Next media" }).click();
    await expect.element(screen.getByLabelText("Clip b")).toBeVisible();
    expect(first.paused).toBe(true);
    await expect.element(play(screen)).toBeVisible();
    await expect.element(pause(screen)).not.toBeInTheDocument();
  });

  it("stops the video when a vertical player moves to another slide", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    const first = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await screen.getByRole("button", { name: "Next media" }).click();
    await expect.element(screen.getByLabelText("Clip b")).toBeVisible();
    expect(first.paused).toBe(true);
    await expect.element(play(screen)).toBeVisible();
    await expect.element(pause(screen)).not.toBeInTheDocument();
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(calls.play.at(-1)).toBe(videoOf(screen, "b"));
  });

  it("stops when the preview is destroyed", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    screen.unmount();
    expect(calls.pause).toContain(video);
    expect(video.paused).toBe(true);
  });

  it.each([
    ["threads", "post"],
    ["instagram", "reel"],
  ] as const)(
    "starts fresh when only the media id changes behind the same source (%s)",
    async (platform, format) => {
      const src = `${videoSrc}shared`;
      const screen = render(SocialPreview, {
        model: model(platform, format, [clip("a", { src, alt: "Shared clip" })]),
        playableVideo: labels,
      });
      const old = videoByLabel(screen, "Shared clip");
      await play(screen).click();
      await expect.element(pause(screen)).toBeVisible();
      await screen.rerender({
        model: model(platform, format, [clip("other", { src, alt: "Shared clip" })]),
      });
      await expect.element(play(screen)).toBeVisible();
      expect(old.paused).toBe(true);
      expect(old.isConnected).toBe(false);
      expect(screen.getByLabelText("Shared clip").element()).not.toBe(old);
    },
  );

  it("stops when the media source changes", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await screen.rerender({ model: model("x", "post", [clip("other")]) });
    await expect.element(screen.getByLabelText("Clip other")).toBeVisible();
    expect(video.paused).toBe(true);
    await expect.element(play(screen)).toBeVisible();
  });

  it("does not interrupt playback when the model is rebuilt with the same media", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await screen.rerender({ model: model("x", "post", [clip("a")]) });
    await expect.element(pause(screen)).toBeVisible();
    expect(videoOf(screen, "a")).toBe(video);
    expect(video.paused).toBe(false);
  });

  it("stops a vertical player when the host stops offering playback", async () => {
    const screen = render(SocialPreview, {
      model: model("tiktok", "video", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await screen.rerender({ playableVideo: undefined });
    expect(video.paused).toBe(true);
    await expect.element(pause(screen)).not.toBeInTheDocument();
  });

  it("stops when the preview is hidden, such as a collapsed disclosure", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    screen.container.style.display = "none";
    await expect.poll(() => video.paused).toBe(true);
  });

  it("stops when a disclosure collapses around a video that has already scrolled out of view", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const details = document.createElement("details");
    details.open = true;
    const summary = document.createElement("summary");
    summary.textContent = "Review history";
    details.append(summary, screen.container);
    document.body.append(details);
    const spacer = document.createElement("div");
    spacer.style.height = "4000px";
    details.after(spacer);
    try {
      const video = videoOf(screen, "a");
      await play(screen).click();
      await expect.element(pause(screen)).toBeVisible();
      window.scrollTo(0, 3000);
      await vi.waitFor(() => expect(rectOf(video).bottom).toBeLessThan(0));
      // Give an IntersectionObserver time to report the scroll before the collapse; it
      // reports nothing for a collapse around an element that is already out of view.
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(video.paused).toBe(false);
      details.open = false;
      await expect.poll(() => video.paused, { timeout: 3000 }).toBe(true);
    } finally {
      spacer.remove();
      details.remove();
      window.scrollTo(0, 0);
    }
  });

  it("keeps playing when the preview is only scrolled out of view", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const spacer = document.createElement("div");
    spacer.style.height = "4000px";
    document.body.append(spacer);
    try {
      const video = videoOf(screen, "a");
      await play(screen).click();
      await expect.element(pause(screen)).toBeVisible();
      window.scrollTo(0, 3000);
      await vi.waitFor(() => expect(rectOf(video).bottom).toBeLessThan(0));
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(video.paused).toBe(false);
    } finally {
      spacer.remove();
      window.scrollTo(0, 0);
    }
  });
});

describe("source failures", () => {
  it("shows no message for a preload failure and reloads the source before retrying", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    failSource(video);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(calls.log).toEqual(["load", "play"]);
    expect(video.error).toBeNull();
  });

  it("falls back to paused with a message when the source fails during playback, and retries", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    failSource(video);
    await expect.element(screen.getByRole("alert")).toHaveTextContent(labels.errorLabel);
    await expect.element(play(screen)).toBeVisible();
    expect(video.paused).toBe(true);
    calls.log.length = 0;
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(calls.log).toEqual(["load", "play"]);
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("shows one message and stays retryable when the reload fails again", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    failSource(video);
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect.element(play(screen)).toBeVisible();
    // The retry starts, hangs, and then the source fails again: an `error` event and a rejection.
    outcome = "hang";
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    failSource(video);
    await expect.element(play(screen)).toBeVisible();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByRole("alert").elements()).toHaveLength(1);
    outcome = "start";
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });
});

describe("cover frame", () => {
  it("shows the chosen frame first and starts the first play from the beginning", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a", { previewFrameSeconds: 1.25 })]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await expect.poll(() => video.currentTime).toBe(1.25);
    expect(calls.play).toHaveLength(0);
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(calls.seeks.at(-1)).toEqual({ element: video, time: 0 });
    await vi.waitFor(() => expect(video.currentTime).toBeGreaterThan(0.1));
    await pause(screen).click();
    await expect.element(play(screen)).toBeVisible();
    const resumeAt = video.currentTime;
    expect(resumeAt).toBeGreaterThan(0.1);
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(video.currentTime).toBeGreaterThanOrEqual(resumeAt);
    expect(video.currentTime).toBeLessThan(resumeAt + 1);
  });

  it("does not jump back to the cover frame when metadata arrives after the video was played", async () => {
    readyState = 0;
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a", { previewFrameSeconds: 2 })]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await expect.element(play(screen)).toBeVisible();
    expect(video.currentTime).toBe(0);
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await vi.waitFor(() => expect(video.currentTime).toBeGreaterThan(0.2));
    await pause(screen).click();
    await expect.element(play(screen)).toBeVisible();
    const pausedAt = video.currentTime;
    readyState = 1;
    loadMetadata(video);
    expect(video.currentTime).toBe(pausedAt);
  });

  it("starts at the beginning again when a press was cancelled before playback began", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a", { previewFrameSeconds: 2 })]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await expect.poll(() => video.currentTime).toBe(2);
    outcome = "hang";
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await pause(screen).click();
    await expect.element(play(screen)).toBeVisible();
    loadMetadata(video);
    outcome = "start";
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(calls.seeks.at(-1)).toEqual({ element: video, time: 0 });
    expect(video.currentTime).toBeLessThan(0.5);
  });

  it("resumes where it paused after a late loadedmetadata", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a", { previewFrameSeconds: 2 })]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await vi.waitFor(() => expect(video.currentTime).toBeGreaterThan(0.2));
    await pause(screen).click();
    await expect.element(play(screen)).toBeVisible();
    const pausedAt = video.currentTime;
    loadMetadata(video);
    expect(video.currentTime).toBe(pausedAt);
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(video.currentTime).toBeGreaterThanOrEqual(pausedAt);
  });

  it("resumes where it paused when the model is rebuilt with the same media", async () => {
    const make = () => model("x", "post", [clip("a", { previewFrameSeconds: 1.25 })]);
    const screen = render(SocialPreview, { model: make(), playableVideo: labels });
    const video = videoOf(screen, "a");
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    await pause(screen).click();
    await expect.element(play(screen)).toBeVisible();
    fake(video).currentTime = 4;
    await screen.rerender({ model: make() });
    expect(videoOf(screen, "a")).toBe(video);
    expect(video.currentTime).toBe(4);
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    expect(video.currentTime).toBeGreaterThanOrEqual(4);
  });

  it("keeps the position when metadata arrives while play() is still pending", async () => {
    readyState = 0;
    outcome = "hang";
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a", { previewFrameSeconds: 2 })]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await expect.element(play(screen)).toBeVisible();
    await play(screen).click();
    await expect.element(pause(screen)).toBeVisible();
    // The press is in flight: the element is no longer paused, but nothing has played yet.
    expect(calls.play).toHaveLength(1);
    expect(video.paused).toBe(false);
    expect(video.played.length).toBe(0);
    readyState = 1;
    loadMetadata(video);
    expect(video.currentTime).toBe(0);
    expect(calls.seeks).toEqual([]);
  });
});

describe("accessibility and layout", () => {
  it("is keyboard operable with a visible focus ring", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const button = play(screen);
    await expect.element(button).toBeVisible();
    await userEvent.tab();
    expect(document.activeElement).toBe(button.element());
    const style = getComputedStyle(button.element());
    expect(style.outlineStyle).toBe("solid");
    expect(Number.parseFloat(style.outlineWidth)).toBeGreaterThanOrEqual(2);
    expect(style.outlineColor).toBe("rgb(255, 255, 255)");
    expect(style.boxShadow).toContain("rgba(0, 0, 0, 0.7)");
    await userEvent.keyboard("{Enter}");
    await expect.element(pause(screen)).toBeVisible();
    await userEvent.keyboard(" ");
    await expect.element(play(screen)).toBeVisible();
  });

  it.each([
    ["pill in a single tile", "x", "post", [clip("a")]],
    ["icon in a grid tile", "x", "post", [clip("a"), clip("b")]],
    ["pill in a Reel", "instagram", "reel", [clip("a")]],
    ["pill in a Story", "instagram", "story", [clip("a")]],
    ["icon in a carousel", "threads", "post", [clip("a"), clip("b")]],
  ] as const)(
    "keeps the %s at least 44px in both directions",
    async (_name, platform, format, media) => {
      const screen = render(SocialPreview, {
        model: model(platform, format, [...media]),
        playableVideo: labels,
      });
      const button = play(screen).first();
      await expect.element(button).toBeVisible();
      const box = rectOf(button.element());
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    },
  );

  it("keeps the Reel control inside the frame, above the caption and clear of the actions at 390px", async () => {
    await phone();
    const screen = render(SocialPreview, {
      model: createPreviewModel({
        platform: "instagram",
        format: "reel",
        media: [clip("a")],
        segments: [
          {
            id: "p",
            text: "A long caption that wraps over several lines so the control has to stay above all of it.",
          },
        ],
      }),
      playableVideo: labels,
    });
    const button = play(screen);
    await expect.element(button).toBeVisible();
    const frame = screen.container.querySelector(".vertical-preview")!;
    const box = rectOf(button.element());
    expect(box.top).toBeGreaterThanOrEqual(rectOf(frame).top);
    expect(box.bottom).toBeLessThanOrEqual(rectOf(frame).bottom);
    const caption = screen.container.querySelector(".vertical-copy p")!;
    expect(box.bottom).toBeLessThanOrEqual(rectOf(caption).top);
    expect(overlaps(button.element(), screen.container.querySelector(".action-stack")!)).toBe(
      false,
    );
    expect(overlaps(button.element(), screen.container.querySelector(".author-row")!)).toBe(false);
  });

  it("keeps the Story control above the reply bar at 390px", async () => {
    await phone();
    const screen = render(SocialPreview, {
      model: model("instagram", "story", [clip("a")]),
      playableVideo: labels,
    });
    const button = play(screen);
    await expect.element(button).toBeVisible();
    const reply = screen.container.querySelector(".story-reply")!;
    expect(overlaps(button.element(), reply)).toBe(false);
    expect(rectOf(button.element()).bottom).toBeLessThanOrEqual(rectOf(reply).top);
    expect(topElementAtCenter(button.element())?.closest("button")).toBe(button.element());
  });

  it("sits at the inline start, so it moves to the right in right-to-left pages", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const button = play(screen);
    await expect.element(button).toBeVisible();
    const tile = rectOf(videoOf(screen, "a").parentElement!);
    const start = rectOf(button.element());
    expect(start.left - tile.left).toBeLessThan(tile.right - start.right);
    document.documentElement.dir = "rtl";
    await expect
      .poll(() => {
        const box = rectOf(button.element());
        return tile.right - box.right < box.left - tile.left;
      })
      .toBe(true);
  });

  it.each(["ltr", "rtl"] as const)(
    "keeps the control clear of the duration badge on a single tile (%s, 390px)",
    async (direction) => {
      await phone();
      document.documentElement.dir = direction;
      const screen = render(SocialPreview, {
        model: model("x", "post", [clip("a")]),
        playableVideo: labels,
      });
      const button = play(screen);
      await expect.element(button).toBeVisible();
      const badge = videoOf(screen, "a").parentElement!.querySelector(".duration")!;
      expect(overlaps(button.element(), badge)).toBe(false);
      // The badge sits at the opposite inline end from the control.
      const tile = rectOf(videoOf(screen, "a").parentElement!);
      const badgeBox = rectOf(badge);
      const buttonBox = rectOf(button.element());
      expect(Math.sign(badgeBox.left - tile.left - (tile.right - badgeBox.right))).toBe(
        -Math.sign(buttonBox.left - tile.left - (tile.right - buttonBox.right)),
      );
    },
  );

  it.each([
    ["ltr", false],
    ["rtl", false],
    ["ltr", true],
    ["rtl", true],
  ] as const)(
    "keeps the carousel control clear of the arrows and dots on a 16:9 middle slide (%s, coarse pointer %s)",
    async (direction, coarse) => {
      await phone();
      if (coarse) await coarsePointer();
      document.documentElement.dir = direction;
      const screen = render(SocialPreview, {
        model: model("threads", "post", [wide("a"), wide("b"), wide("c")]),
        playableVideo: labels,
      });
      await screen.getByRole("button", { name: "Next media" }).click();
      await expect.element(screen.getByLabelText("Clip b")).toBeVisible();
      const button = play(screen);
      await expect.element(button).toBeVisible();
      const carousel = screen.container.querySelector(".media-carousel")!;
      const others = [
        ...carousel.querySelectorAll(".carousel-button, .carousel-dots button, .carousel-count"),
      ];
      expect(others.length).toBeGreaterThanOrEqual(5);
      for (const other of others) expect(overlaps(button.element(), other)).toBe(false);
      const box = rectOf(button.element());
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      const tile = rectOf(carousel);
      expect(box.left).toBeGreaterThanOrEqual(tile.left);
      expect(box.right).toBeLessThanOrEqual(tile.right);
    },
  );

  it("keeps the arrows and dots tappable while the carousel shows a long error", async () => {
    await phone();
    const screen = render(SocialPreview, {
      model: model("threads", "post", [wide("a"), wide("b"), wide("c")]),
      playableVideo: { ...labels, errorLabel: longError },
    });
    await screen.getByRole("button", { name: "Next media" }).click();
    outcome = new DOMException("blocked", "NotAllowedError");
    await play(screen).click();
    const alert = screen.getByRole("alert");
    await expect.element(alert).toBeVisible();
    const carousel = screen.container.querySelector(".media-carousel")!;
    for (const control of carousel.querySelectorAll(".carousel-button, .carousel-dots button")) {
      expect(overlaps(alert.element(), control)).toBe(false);
      expect(topElementAtCenter(control)?.closest("button")).toBe(control);
    }
    expect(topElementAtCenter(play(screen).element())?.closest("button")).toBe(
      play(screen).element(),
    );
  });

  it.each([
    ["without", false],
    ["with", true],
  ] as const)(
    "keeps the retry button visible and tappable beside a long error in a four-video grid at 390px (%s a coarse pointer)",
    async (_name, coarse) => {
      await phone();
      if (coarse) await coarsePointer();
      const screen = render(SocialPreview, {
        model: model("x", "post", [clip("a"), clip("b"), clip("c"), clip("d")]),
        playableVideo: { ...labels, errorLabel: longError },
      });
      outcome = new DOMException("blocked", "NotAllowedError");
      const button = play(screen).first();
      await button.click();
      const alert = screen.getByRole("alert");
      await expect.element(alert).toBeVisible();
      const alertElement = alert.element();
      const buttonElement = button.element();
      expect(overlaps(buttonElement, alertElement)).toBe(false);
      expect(topElementAtCenter(buttonElement)?.closest("button")).toBe(buttonElement);
      // Readable: not covered or clipped, and the whole text fits.
      expect(alertElement.contains(topElementAtCenter(alertElement))).toBe(true);
      expect(alertElement.scrollWidth).toBeLessThanOrEqual(alertElement.clientWidth + 1);
      const box = rectOf(alertElement);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(window.innerWidth);
      // Every small tile still has its tappable control.
      for (const control of play(screen).elements()) {
        expect(topElementAtCenter(control)?.closest("button")).toBe(control);
      }
      outcome = "start";
      await button.click();
      await expect.element(pause(screen).first()).toBeVisible();
      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    },
  );

  it.each([
    ["a single tile", "x", "post"],
    ["a Reel", "instagram", "reel"],
    ["a Story", "instagram", "story"],
  ] as const)(
    "shows a long error beside the control without covering it in %s at 390px",
    async (_name, platform, format) => {
      await phone();
      const screen = render(SocialPreview, {
        model: model(platform, format, [clip("a")]),
        playableVideo: { ...labels, errorLabel: longError },
      });
      outcome = new DOMException("blocked", "NotAllowedError");
      const button = play(screen);
      await button.click();
      const alert = screen.getByRole("alert");
      await expect.element(alert).toBeVisible();
      expect(overlaps(button.element(), alert.element())).toBe(false);
      expect(topElementAtCenter(button.element())?.closest("button")).toBe(button.element());
      expect(alert.element().contains(topElementAtCenter(alert.element()))).toBe(true);
    },
  );
});

describe("the shared alert below small tiles", () => {
  const refuse = () => {
    outcome = new DOMException("blocked", "NotAllowedError");
  };
  const alerts = (screen: ReturnType<typeof render>) => screen.getByRole("alert");

  it("announces a second failure with a new alert linked to its own button", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    refuse();
    await play(screen).nth(0).click();
    await expect.element(alerts(screen)).toBeVisible();
    const firstAlert = alerts(screen).element();
    expect(play(screen).nth(0).element().getAttribute("aria-describedby")).toBe(firstAlert.id);
    await play(screen).nth(1).click();
    await vi.waitFor(() => expect(alerts(screen).element()).not.toBe(firstAlert));
    expect(alerts(screen).elements()).toHaveLength(1);
    expect(firstAlert.isConnected).toBe(false);
    const secondAlert = alerts(screen).element();
    expect(play(screen).nth(1).element().getAttribute("aria-describedby")).toBe(secondAlert.id);
    expect(play(screen).nth(0).element().hasAttribute("aria-describedby")).toBe(false);
  });

  it("clears the alert when a video that has not failed starts, even after two failures", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a"), clip("b"), clip("c")]),
      playableVideo: labels,
    });
    refuse();
    await play(screen).nth(0).click();
    await play(screen).nth(1).click();
    await expect.element(alerts(screen)).toBeVisible();
    outcome = "start";
    await play(screen).nth(2).click();
    await expect.element(alerts(screen)).not.toBeInTheDocument();
    for (const button of play(screen).elements()) {
      expect(button.hasAttribute("aria-describedby")).toBe(false);
    }
  });

  it("clears the alert when the first video to fail plays again", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    refuse();
    await play(screen).nth(0).click();
    await play(screen).nth(1).click();
    await expect.element(alerts(screen)).toBeVisible();
    outcome = "start";
    await play(screen).nth(0).click();
    await expect.element(alerts(screen)).not.toBeInTheDocument();
    for (const button of [...play(screen).elements(), ...pause(screen).elements()]) {
      expect(button.hasAttribute("aria-describedby")).toBe(false);
    }
  });

  it.each([
    ["grid", "x"],
    ["carousel", "threads"],
  ] as const)(
    "shows exactly one alert when the layout drops from two items to one (%s)",
    async (_name, platform) => {
      const screen = render(SocialPreview, {
        model: model(platform, "post", [clip("a"), clip("b")]),
        playableVideo: labels,
      });
      refuse();
      await play(screen).nth(0).click();
      await expect.element(alerts(screen)).toBeVisible();
      await screen.rerender({ model: model(platform, "post", [clip("a")]) });
      await expect.element(alerts(screen)).toBeVisible();
      expect(alerts(screen).elements()).toHaveLength(1);
      outcome = "start";
      await play(screen).click();
      await expect.element(pause(screen)).toBeVisible();
      await expect.element(alerts(screen)).not.toBeInTheDocument();
    },
  );

  it("clears the alert when the failed carousel slide is left", async () => {
    const screen = render(SocialPreview, {
      model: model("threads", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    refuse();
    await play(screen).click();
    await expect.element(alerts(screen)).toBeVisible();
    await screen.getByRole("button", { name: "Next media" }).click();
    await expect.element(screen.getByLabelText("Clip b")).toBeVisible();
    await expect.element(alerts(screen)).not.toBeInTheDocument();
  });

  it.each([
    ["a single tile", [clip("a")]],
    ["a grid", [clip("a"), clip("b")]],
  ] as const)(
    "keeps the same alert element when the model is rebuilt with the same media (%s)",
    async (_name, media) => {
      const screen = render(SocialPreview, {
        model: model("x", "post", [...media]),
        playableVideo: labels,
      });
      refuse();
      await play(screen).nth(0).click();
      await expect.element(alerts(screen)).toBeVisible();
      const alert = alerts(screen).element();
      await screen.rerender({ model: model("x", "post", [...media]) });
      await expect.element(alerts(screen)).toBeVisible();
      expect(alerts(screen).elements()).toHaveLength(1);
      expect(alerts(screen).element()).toBe(alert);
      expect(alert.isConnected).toBe(true);
    },
  );

  it("does not bring back an earlier failure's alert when the model is rebuilt", async () => {
    const make = () => model("x", "post", [clip("a"), clip("b")]);
    const screen = render(SocialPreview, { model: make(), playableVideo: labels });
    refuse();
    await play(screen).nth(0).click();
    await expect.element(alerts(screen)).toBeVisible();
    outcome = "start";
    await play(screen).nth(1).click();
    await expect.element(alerts(screen)).not.toBeInTheDocument();
    await screen.rerender({ model: make() });
    await expect.element(pause(screen)).toBeVisible();
    await expect.element(alerts(screen)).not.toBeInTheDocument();
    for (const button of [...play(screen).elements(), ...pause(screen).elements()]) {
      expect(button.hasAttribute("aria-describedby")).toBe(false);
    }
  });

  it("gives every preview on the page its own alert id", async () => {
    const first = render(SocialPreview, {
      model: model("x", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    const second = render(SocialPreview, {
      model: model("x", "post", [clip("c"), clip("d")]),
      playableVideo: labels,
    });
    refuse();
    const inFirst = page
      .elementLocator(first.container)
      .getByRole("button", { name: "Play video" });
    const inSecond = page
      .elementLocator(second.container)
      .getByRole("button", { name: "Play video" });
    await inFirst.nth(0).click();
    await inSecond.nth(0).click();
    await expect.element(alerts(first).first()).toBeVisible();
    const ids = alerts(first)
      .elements()
      .map((alert) => alert.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(inFirst.nth(0).element().getAttribute("aria-describedby")).toBe(ids[0]);
    expect(inSecond.nth(0).element().getAttribute("aria-describedby")).toBe(ids[1]);
  });

  it("marks the failed button without relying on colour", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    refuse();
    await play(screen).nth(0).click();
    await expect.element(alerts(screen)).toBeVisible();
    const marked = getComputedStyle(play(screen).nth(0).element()).boxShadow;
    const plain = getComputedStyle(play(screen).nth(1).element()).boxShadow;
    expect(marked).not.toBe(plain);
    expect(marked).toContain("inset");
  });

  it.each([
    ["X", "x", false],
    ["Threads", "threads", false],
    ["Discord", "discord", false],
    ["Telegram", "telegram", false],
    ["Reddit carousel", "reddit", false],
    ["Facebook", "facebook", true],
    ["LinkedIn", "linkedin", true],
    ["Instagram", "instagram", true],
  ] as const)(
    "indents the alert only where the media runs to the card edge (%s)",
    async (_name, platform, gutter) => {
      await phone();
      const screen = render(SocialPreview, {
        model: model(platform, "post", [clip("a"), clip("b")]),
        playableVideo: labels,
      });
      refuse();
      await play(screen).nth(0).click();
      await expect.element(alerts(screen)).toBeVisible();
      const alert = alerts(screen).element();
      const padding = Number.parseFloat(getComputedStyle(alert).paddingInlineStart);
      if (gutter) {
        expect(padding).toBeGreaterThanOrEqual(8);
        const card = screen.container.querySelector(".social-preview")!;
        expect(rectOf(alert).left + padding - rectOf(card).left).toBeGreaterThanOrEqual(8);
      } else {
        expect(padding).toBe(0);
      }
    },
  );

  it("does not indent the alert for media inside a LinkedIn reply", async () => {
    await phone();
    const screen = render(SocialPreview, {
      model: createPreviewModel({
        platform: "linkedin",
        format: "thread",
        segments: [
          { id: "p", text: "Post" },
          { id: "r", text: "Reply", media: [clip("a"), clip("b")] },
        ],
      }),
      playableVideo: labels,
    });
    refuse();
    await play(screen).nth(0).click();
    await expect.element(alerts(screen)).toBeVisible();
    expect(Number.parseFloat(getComputedStyle(alerts(screen).element()).paddingInlineStart)).toBe(
      0,
    );
  });

  it("keeps the failed button marked in forced-colours mode, where shadows are removed", async () => {
    await commands.setForcedColors(true);
    expect(matchMedia("(forced-colors: active)").matches).toBe(true);
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    refuse();
    await play(screen).nth(0).click();
    await expect.element(alerts(screen)).toBeVisible();
    const failed = getComputedStyle(play(screen).nth(0).element());
    const plain = getComputedStyle(play(screen).nth(1).element());
    expect([plain.borderTopStyle, plain.borderTopWidth]).toEqual(["solid", "1px"]);
    expect([failed.borderTopStyle, failed.borderTopWidth]).toEqual(["double", "3px"]);
    expect(rectOf(play(screen).nth(0).element()).height).toBeGreaterThanOrEqual(44);
  });
});

describe("narrow touch carousels", () => {
  it.each(
    (
      [
        [326, 16 / 9],
        [326, 1.91],
        [296, 16 / 9],
        [296, 1.91],
        // The shortest container the preview supports: the raised control would otherwise clip.
        [256, 1.91],
      ] as const
    ).flatMap(([width, ratio]) =>
      (["ltr", "rtl"] as const).map((direction) => [width, ratio, direction] as const),
    ),
  )(
    "keeps the centred control clear of the dots and arrows in a %spx container at ratio %s (%s)",
    async (width, ratio, direction) => {
      await phone();
      await coarsePointer();
      document.documentElement.dir = direction;
      const screen = render(SocialPreview, {
        model: model("threads", "post", [
          clip("a", { aspectRatio: ratio }),
          clip("b", { aspectRatio: ratio }),
          clip("c", { aspectRatio: ratio }),
        ]),
        playableVideo: labels,
      });
      screen.container.style.width = `${width}px`;
      // The position dots stay tappable in every case; the arrows are partly under them at 256px.
      await screen.getByRole("button", { name: "Show media 2" }).click();
      await expect.element(screen.getByLabelText("Clip b")).toBeVisible();
      const button = play(screen);
      await expect.element(button).toBeVisible();
      const carousel = screen.container.querySelector(".media-carousel")!;
      // The scenario this guards: a carousel too short to hold the control above the dots.
      expect(rectOf(carousel).height).toBeLessThan(143);
      const others = [...carousel.querySelectorAll(".carousel-button, .carousel-dots button")];
      expect(others.length).toBeGreaterThanOrEqual(4);
      for (const other of others) expect(overlaps(button.element(), other)).toBe(false);
      const box = rectOf(button.element());
      expect(box.top).toBeGreaterThanOrEqual(rectOf(carousel).top);
      expect(box.bottom).toBeLessThanOrEqual(rectOf(carousel).bottom);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    },
  );
});
