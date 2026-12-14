<script lang="ts">
  import MicroPage from "./pages/MicroPage.svelte";
  import LinkedInPage from "./pages/LinkedInPage.svelte";
  import FacebookPage from "./pages/FacebookPage.svelte";
  import InstagramPage from "./pages/InstagramPage.svelte";
  import YouTubePage from "./pages/YouTubePage.svelte";
  import TikTokPage from "./pages/TikTokPage.svelte";
  import DiscordPage from "./pages/DiscordPage.svelte";
  import TelegramPage from "./pages/TelegramPage.svelte";
  import ThreadsPage from "./pages/ThreadsPage.svelte";
  import MastodonPage from "./pages/MastodonPage.svelte";
  import PixelfedPage from "./pages/PixelfedPage.svelte";
  import PeerTubePage from "./pages/PeerTubePage.svelte";
  import PinterestPage from "./pages/PinterestPage.svelte";
  import GoogleBusinessPage from "./pages/GoogleBusinessPage.svelte";
  import DevNullPage from "./pages/DevNullPage.svelte";
  import CommunityPage from "./pages/CommunityPage.svelte";
  import type { Component } from "svelte";
  import {
    platformNames,
    type PreviewModel,
    type PreviewPlatform,
    type PreviewScheme,
  } from "./model";
  import type { PageShellProps } from "./pages/types";
  import SocialPreview from "./SocialPreview.svelte";
  import { fillLabel, previewLabels, providePreviewLabels, type PreviewLabels } from "./labels";

  const pages = {
    x: MicroPage,
    bluesky: MicroPage,
    linkedin: LinkedInPage,
    facebook: FacebookPage,
    instagram: InstagramPage,
    youtube: YouTubePage,
    tiktok: TikTokPage,
    discord: DiscordPage,
    telegram: TelegramPage,
    threads: ThreadsPage,
    mastodon: MastodonPage,
    pixelfed: PixelfedPage,
    peertube: PeerTubePage,
    pinterest: PinterestPage,
    googlebusiness: GoogleBusinessPage,
    devnull: DevNullPage,
    reddit: CommunityPage,
    lemmy: CommunityPage,
    piefed: CommunityPage,
  } satisfies Record<PreviewPlatform, Component<PageShellProps>>;

  interface Props {
    model: PreviewModel;
    class?: string;
    scheme?: PreviewScheme;
    /** Localized strings for everything the preview renders itself; English by default. */
    labels?: PreviewLabels;
  }

  let { model, class: className = "", scheme = "system", labels }: Props = $props();
  providePreviewLabels(() => labels);
  const t = previewLabels();
  const platformName = $derived(platformNames[model.platform]);
  const Shell = $derived(model.platform === "unsupported" ? undefined : pages[model.platform]);
</script>

<div
  class="preview-container"
  data-preview-scheme={scheme}
  style:color-scheme={scheme === "system" ? undefined : scheme}
>
  <main
    class={["preview-page", `platform-${model.platform}`, `format-${model.format}`, className]}
    data-preview-shell={model.platform}
    aria-label={fillLabel(t().pagePreview, { platform: platformName })}
  >
    {#if Shell}
      <Shell {model} {scheme} />
    {:else}
      <div class="unsupported-page"><SocialPreview {model} {scheme} /></div>
    {/if}
  </main>
</div>

<style>
  .preview-page {
    width: 100%;
    min-height: 100dvh;
    overflow-x: hidden;
    background: var(--page-bg);
    color: var(--page-fg);
  }

  .preview-page :global(*) {
    box-sizing: border-box;
  }

  .preview-page :global(:where(svg)) {
    display: block;
  }

  :global(:where(.preview-page) .native-page) {
    --native-bg: light-dark(#fff, #101010);
    --native-panel: light-dark(#fff, #181818);
    --native-text: light-dark(#141414, #f3f3f3);
    --native-muted: light-dark(#656565, #aaa);
    --native-border: light-dark(#e4e4e4, #333);
    --native-soft: light-dark(#f3f3f3, #232323);
    min-height: 100dvh;
    background: var(--native-bg);
    color: var(--native-text);
    font:
      14px/1.5 Arial,
      Helvetica,
      sans-serif;
  }

  .unsupported-page {
    display: grid;
    min-height: 100dvh;
    place-items: center;
    padding: 1rem;
  }

  .preview-container {
    --page-bg: light-dark(#fff, #000);
    --page-surface: light-dark(#fff, #121212);
    --page-fg: light-dark(#0f1419, #e7e9ea);
    --page-muted: light-dark(#536471, #71767b);
    --page-border: light-dark(#eff3f4, #2f3336);
    --page-soft: light-dark(#f7f9f9, #16181c);

    container: social-page / inline-size;
    width: 100%;
    min-width: 0;
    color-scheme: light dark;
  }

  .preview-container[data-preview-scheme="light"] {
    color-scheme: light;
  }

  .preview-container[data-preview-scheme="dark"] {
    color-scheme: dark;
  }

  :global(.dark) .preview-container[data-preview-scheme="system"] {
    color-scheme: dark;
  }

  :global(.light) .preview-container[data-preview-scheme="system"] {
    color-scheme: light;
  }
</style>
