import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-svelte";
import { userEvent } from "vitest/browser";
import SocialPreview from "./SocialPreview.svelte";
import { createPreviewModel, type PreviewMedia } from "./model";

// VP9 and Opus, which every Chromium build decodes (the arm64 CI build has no H.264).
const src = new URL("./fixtures/clip.webm", import.meta.url).href;
const clip = (id: string, extra: Partial<PreviewMedia> = {}): PreviewMedia => ({
  id,
  kind: "video",
  src,
  alt: `Clip ${id}`,
  ...extra,
});
const image = (id: string): PreviewMedia => ({
  id,
  kind: "image",
  src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='500'%3E%3Crect width='400' height='500' fill='teal'/%3E%3C/svg%3E",
  alt: `${id} artwork`,
});
type Screen = ReturnType<typeof render>;
// SAFETY: every clip in these models renders as a <video> element.
const video = (screen: Screen, id: string) =>
  screen.getByLabelText(`Clip ${id}`).element() as HTMLVideoElement;
const playing = (element: HTMLVideoElement) => !element.paused && element.currentTime > 0;

describe("feed video playback", () => {
  it("plays with sound from the start on press and hands over to the browser's controls", async () => {
    const screen = render(SocialPreview, {
      model: createPreviewModel({ platform: "x", media: [clip("a", { previewFrameSeconds: 2 })] }),
    });
    const element = video(screen, "a");
    await expect.poll(() => element.currentTime).toBeCloseTo(2, 1);
    expect(element.paused).toBe(true);

    await screen.getByRole("button", { name: "Play video" }).click();

    await expect.poll(() => playing(element)).toBe(true);
    expect(element.played.start(0)).toBeLessThan(0.5);
    expect(element.muted).toBe(false);
    expect(element.controls).toBe(true);
    expect(document.activeElement).toBe(element);
    await expect
      .element(screen.getByRole("button", { name: "Play video" }))
      .not.toBeInTheDocument();
  });

  it("plays one video at a time, also across previews", async () => {
    const first = render(SocialPreview, {
      model: createPreviewModel({ platform: "x", media: [clip("a")] }),
    });
    const second = render(SocialPreview, {
      model: createPreviewModel({ platform: "mastodon", media: [clip("b")] }),
    });
    // Both previews share the document. The first button goes once its video
    // plays, so the second press reaches the other preview.
    const buttons = second.getByRole("button", { name: "Play video" });
    await buttons.nth(0).click();
    await expect.poll(() => playing(video(first, "a"))).toBe(true);

    await buttons.nth(0).click();

    await expect.poll(() => playing(video(second, "b"))).toBe(true);
    expect(video(first, "a").paused).toBe(true);
  });

  it("stops when the carousel moves to another slide", async () => {
    const screen = render(SocialPreview, {
      model: createPreviewModel({ platform: "instagram", media: [clip("a"), image("b")] }),
    });
    const element = video(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.poll(() => playing(element)).toBe(true);

    await screen.getByRole("button", { name: "Next media" }).click();

    expect(element.paused).toBe(true);
  });

  it("stops when the preview is hidden or destroyed, not when it scrolls away", async () => {
    const screen = render(SocialPreview, {
      model: createPreviewModel({ platform: "x", media: [clip("a")] }),
    });
    const element = video(screen, "a");
    const container = screen.container as HTMLElement;
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.poll(() => playing(element)).toBe(true);

    container.style.transform = "translateY(-200vh)";
    const scrolledAt = element.currentTime;
    await expect.poll(() => element.currentTime).toBeGreaterThan(scrolledAt);
    expect(element.paused).toBe(false);

    container.style.display = "none";
    await expect.poll(() => element.paused).toBe(true);

    container.style.display = "";
    container.style.transform = "";
    await userEvent.click(element);
    await expect.poll(() => element.paused).toBe(false);
    screen.unmount();
    expect(element.paused).toBe(true);
  });

  it("shows a message when the video cannot play, and the next press retries", async () => {
    const screen = render(SocialPreview, {
      model: createPreviewModel({
        platform: "x",
        media: [clip("a", { src: "data:video/webm;base64,AAAA" })],
      }),
    });
    const play = screen.getByRole("button", { name: "Play video" });
    await play.click();

    await expect.element(screen.getByRole("alert")).toHaveTextContent("Could not play video.");
    expect(video(screen, "a").controls).toBe(false);

    await play.click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect.element(play).toBeVisible();
  });

  it("leaves the tile that stands for more media a still frame", async () => {
    const screen = render(SocialPreview, {
      model: createPreviewModel({
        platform: "facebook",
        media: [clip("a"), image("b"), image("c"), image("d"), clip("e"), image("f")],
      }),
    });
    await expect.element(screen.getByText("+1")).toBeVisible();
    expect(screen.getByRole("button", { name: "Play video" }).elements()).toHaveLength(1);
  });

  it("uses the host's labels", async () => {
    const screen = render(SocialPreview, {
      model: createPreviewModel({ platform: "x", media: [clip("a")] }),
      videoLabels: { play: "Reproduzir vídeo" },
    });
    await expect.element(screen.getByRole("button", { name: "Reproduzir vídeo" })).toBeVisible();
  });
});

describe("vertical video playback", () => {
  it("plays and pauses with a press anywhere on the video and draws its progress", async () => {
    const screen = render(SocialPreview, {
      model: createPreviewModel({ platform: "instagram", format: "reel", media: [clip("a")] }),
    });
    const element = video(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();

    await expect.poll(() => playing(element)).toBe(true);
    expect(element.muted).toBe(false);
    expect(element.controls).toBe(false);
    const progress = screen.container.querySelector<HTMLElement>(".player-progress span")!;
    await expect.poll(() => Number.parseFloat(progress.style.width)).toBeGreaterThan(0);

    await screen.getByRole("button", { name: "Pause video" }).click();
    await expect.poll(() => element.paused).toBe(true);
    await expect.element(screen.getByRole("button", { name: "Play video" })).toBeVisible();
  });

  it("stops when the player moves to another slide", async () => {
    const screen = render(SocialPreview, {
      model: createPreviewModel({
        platform: "instagram",
        format: "story",
        media: [clip("a"), clip("b")],
      }),
    });
    const element = video(screen, "a");
    await screen.getByRole("button", { name: "Play video" }).click();
    await expect.poll(() => playing(element)).toBe(true);

    await screen.getByRole("button", { name: "Next media" }).click();

    expect(element.paused).toBe(true);
    expect(video(screen, "b").paused).toBe(true);
  });
});
