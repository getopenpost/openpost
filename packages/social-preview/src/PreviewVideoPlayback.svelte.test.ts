import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-svelte";
import { page, userEvent } from "vitest/browser";
import SocialPreview from "./SocialPreview.svelte";
import {
  createPreviewModel,
  type PreviewFormat,
  type PreviewMedia,
  type PreviewPlatform,
} from "./model";

// Real decoding is not the point of these tests (the arm64 Chromium used in
// CI containers has no H.264 decoder), so the media element's playback state
// is replaced by a faithful in-memory model that fires the same events a
// browser fires.
interface FakeState {
  paused: boolean;
  currentTime: number;
}
const fakeStates = new WeakMap<HTMLMediaElement, FakeState>();
const stateOf = (element: HTMLMediaElement) => {
  let state = fakeStates.get(element);
  if (!state) {
    state = { paused: true, currentTime: 0 };
    fakeStates.set(element, state);
  }
  return state;
};
const played: HTMLMediaElement[] = [];
const paused: HTMLMediaElement[] = [];
const seeks: Array<{ element: HTMLMediaElement; time: number }> = [];
let playImplementation: (element: HTMLMediaElement) => Promise<void> = () => Promise.resolve();

function finishPlayback(element: HTMLMediaElement) {
  stateOf(element).paused = true;
  element.dispatchEvent(new Event("pause"));
  element.dispatchEvent(new Event("ended"));
}

beforeEach(() => {
  played.length = 0;
  paused.length = 0;
  seeks.length = 0;
  playImplementation = () => Promise.resolve();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
    function (this: HTMLMediaElement) {
      played.push(this);
      return playImplementation(this).then(() => {
        stateOf(this).paused = false;
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
      });
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
    function (this: HTMLMediaElement) {
      paused.push(this);
      if (stateOf(this).paused) return;
      stateOf(this).paused = true;
      this.dispatchEvent(new Event("pause"));
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(
    function (this: HTMLMediaElement) {
      return stateOf(this).paused;
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(
    function (this: HTMLMediaElement) {
      return stateOf(this).currentTime;
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation(function (
    this: HTMLMediaElement,
    time: number,
  ) {
    seeks.push({ element: this, time });
    stateOf(this).currentTime = time;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("dir");
});

const labels = {
  playLabel: "Play video",
  pauseLabel: "Pause",
  errorLabel: "This video could not be played.",
};
const videoSrc = "data:video/mp4;base64,";
const clip = (id: string, extra: Partial<PreviewMedia> = {}): PreviewMedia => ({
  id,
  kind: "video",
  src: `${videoSrc}${id}`,
  alt: `Clip ${id}`,
  durationLabel: "0:12",
  ...extra,
});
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
const videoOf = (
  screen: { getByLabelText: (label: string) => { element: () => Element } },
  id: string,
) => screen.getByLabelText(`Clip ${id}`).element() as HTMLVideoElement;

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
    await expect
      .element(screen.getByRole("button", { name: "Play video" }))
      .not.toBeInTheDocument();
    expect(screen.container.querySelector(".center-play")).not.toBeNull();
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
      const button = screen.getByRole("button", { name: "Play video" });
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
    await expect
      .element(screen.getByRole("button", { name: "Play video" }))
      .not.toBeInTheDocument();
  });

  it("offers one control per video in a grid and none for images beside them", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a"), photo("b"), clip("c")]),
      playableVideo: labels,
    });
    await expect.element(screen.getByRole("button", { name: "Play video" }).first()).toBeVisible();
    expect(screen.getByRole("button", { name: "Play video" }).elements()).toHaveLength(2);
  });

  it("uses English defaults when the host supplies no labels", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: {},
    });
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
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
});

describe("playback", () => {
  it("plays with sound on press and pauses on the next press", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    expect(played).toHaveLength(0);
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    expect(played).toEqual([video]);
    expect(video.muted).toBe(false);
    await screen.getByRole("button", { name: "Pause" }).click();
    await expect.element(screen.getByRole("button", { name: "Play video" })).toBeVisible();
    expect(paused).toEqual([video]);
  });

  it("does not preload more than metadata or start by itself", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await expect.element(screen.getByRole("button", { name: "Play video" })).toBeVisible();
    expect(video.autoplay).toBe(false);
    expect(video.getAttribute("preload")).toBe("metadata");
    expect(played).toHaveLength(0);
  });

  it("returns to paused with a short alert when play() is rejected, then recovers", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    playImplementation = () => Promise.reject(new DOMException("blocked", "NotAllowedError"));
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("This video could not be played.");
    await expect.element(screen.getByRole("button", { name: "Play video" })).toBeVisible();
    expect(videoOf(screen, "a").paused).toBe(true);
    playImplementation = () => Promise.resolve();
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("does not report an interrupted play() as a failure", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    playImplementation = () => Promise.reject(new DOMException("interrupted", "AbortError"));
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Play video" })).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("resets when playback ends so the video can be played again", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a")]),
      playableVideo: labels,
    });
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    finishPlayback(videoOf(screen, "a"));
    await expect.element(screen.getByRole("button", { name: "Play video" })).toBeVisible();
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    expect(played).toHaveLength(2);
  });

  it("pauses another playing video when a video starts, also in another preview", async () => {
    const first = render(SocialPreview, {
      model: model("x", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    const play = first.getByRole("button", { name: "Play video" });
    const pause = first.getByRole("button", { name: "Pause" });
    await play.first().click();
    await expect.element(pause).toBeVisible();
    await play.click();
    await expect.element(pause).toBeVisible();
    expect(pause.elements()).toHaveLength(1);
    expect(paused).toContain(videoOf(first, "a"));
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
    expect(first.getByRole("button", { name: "Pause" }).elements()).toHaveLength(1);
  });

  it("stops the video when the carousel moves to another slide", async () => {
    const screen = render(SocialPreview, {
      model: model("threads", "post", [clip("a"), clip("b")]),
      playableVideo: labels,
    });
    const first = videoOf(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    await screen.getByRole("button", { name: "Next media" }).click();
    await expect.element(screen.getByLabelText("Clip b")).toBeVisible();
    expect(paused).toContain(first);
    expect(first.paused).toBe(true);
    await expect.element(screen.getByRole("button", { name: "Play video" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Pause" })).not.toBeInTheDocument();
  });

  it("stops when the preview is destroyed", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    screen.unmount();
    expect(paused).toContain(video);
    expect(video.paused).toBe(true);
  });

  it("stops when the media item changes", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    await screen.rerender({ model: model("x", "post", [clip("other")]) });
    await expect.element(screen.getByLabelText("Clip other")).toBeVisible();
    expect(video.paused).toBe(true);
    await expect.element(screen.getByRole("button", { name: "Play video" })).toBeVisible();
  });

  it("stops a vertical player when the host stops offering playback", async () => {
    const screen = render(SocialPreview, {
      model: model("tiktok", "video", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    await screen.rerender({ playableVideo: undefined });
    expect(video.paused).toBe(true);
    await expect.element(screen.getByRole("button", { name: "Pause" })).not.toBeInTheDocument();
  });

  it("stops when the preview is hidden, such as a collapsed disclosure", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    screen.container.style.display = "none";
    await expect.poll(() => video.paused).toBe(true);
  });

  it("keeps playing when the preview is only scrolled out of view", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    const spacer = document.createElement("div");
    spacer.style.height = "4000px";
    document.body.prepend(spacer);
    window.scrollTo(0, 3000);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(video.paused).toBe(false);
    spacer.remove();
  });
});

describe("cover frame", () => {
  it("shows the chosen frame first and starts the first play from the beginning", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a", { previewFrameSeconds: 1.25 })]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    video.dispatchEvent(new Event("loadedmetadata"));
    await expect.poll(() => video.currentTime).toBe(1.25);
    expect(played).toHaveLength(0);
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    expect(seeks.at(-1)).toEqual({ element: video, time: 0 });
    stateOf(video).currentTime = 4;
    await screen.getByRole("button", { name: "Pause" }).click();
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    expect(video.currentTime).toBe(4);
  });

  it("does not jump back to the cover frame when metadata arrives after the press", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a", { previewFrameSeconds: 2 })]),
      playableVideo: labels,
    });
    const video = videoOf(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(video.currentTime).toBe(0);
  });
});

describe("accessibility and layout", () => {
  it("is keyboard operable with a visible focus ring", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const button = screen.getByRole("button", { name: "Play video" });
    await expect.element(button).toBeVisible();
    await userEvent.tab();
    expect(document.activeElement).toBe(button.element());
    const style = getComputedStyle(button.element());
    expect(style.outlineStyle).toBe("solid");
    expect(Number.parseFloat(style.outlineWidth)).toBeGreaterThanOrEqual(2);
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    await userEvent.keyboard(" ");
    await expect.element(screen.getByRole("button", { name: "Play video" })).toBeVisible();
  });

  it.each([
    ["pill in a single tile", "x", "post", [clip("a")]],
    ["icon in a grid tile", "x", "post", [clip("a"), clip("b")]],
    ["pill in a Reel", "instagram", "reel", [clip("a")]],
    ["pill in a Story", "instagram", "story", [clip("a")]],
    ["pill in a carousel", "threads", "post", [clip("a"), clip("b")]],
  ] as const)(
    "keeps the %s at least 44px in both directions",
    async (_name, platform, format, media) => {
      const screen = render(SocialPreview, {
        model: model(platform, format, [...media]),
        playableVideo: labels,
      });
      const button = screen.getByRole("button", { name: "Play video" }).first();
      await expect.element(button).toBeVisible();
      const box = button.element().getBoundingClientRect();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    },
  );

  it("keeps the control inside the media frame without covering the caption", async () => {
    const screen = render(SocialPreview, {
      model: model("instagram", "reel", [clip("a")]),
      playableVideo: labels,
    });
    const button = screen.getByRole("button", { name: "Play video" });
    await expect.element(button).toBeVisible();
    const frame = screen.container.querySelector(".vertical-preview")!.getBoundingClientRect();
    const box = button.element().getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(frame.top);
    expect(box.bottom).toBeLessThanOrEqual(frame.bottom);
    const caption = screen.container.querySelector(".vertical-copy p")!.getBoundingClientRect();
    expect(box.bottom).toBeLessThanOrEqual(caption.top);
  });

  it("sits at the inline start, so it moves to the right in right-to-left pages", async () => {
    const screen = render(SocialPreview, {
      model: model("x", "post", [clip("a")]),
      playableVideo: labels,
    });
    const button = screen.getByRole("button", { name: "Play video" });
    await expect.element(button).toBeVisible();
    const tile = videoOf(screen, "a").parentElement!.getBoundingClientRect();
    const left = button.element().getBoundingClientRect();
    expect(left.left - tile.left).toBeLessThan(tile.right - left.right);
    document.documentElement.dir = "rtl";
    await expect
      .poll(() => {
        const box = button.element().getBoundingClientRect();
        return tile.right - box.right < box.left - tile.left;
      })
      .toBe(true);
  });
});
