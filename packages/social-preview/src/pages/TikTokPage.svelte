<script lang="ts">
  import "../brand-accents.css";
  import MessageCircle from "@lucide/svelte/icons/message-circle";
  import Plus from "@lucide/svelte/icons/plus";
  import Search from "@lucide/svelte/icons/search";
  import Send from "@lucide/svelte/icons/send";
  import PlatformGlyph from "../PlatformGlyph.svelte";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import { navItem, ghostRows, mobileNav, searchBox } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
</script>

<header class="tiktok-topbar">
  <div class="tiktok-brand">
    <PlatformGlyph platform="tiktok" label="TikTok" /><strong>TikTok</strong>
  </div>
  {@render searchBox("Search")}
  <div class="top-actions">
    <span class="upload"><Plus /> Upload</span><Send /><MessageCircle /><PreviewAvatar
      identity={model.identity}
      size={34}
    />
  </div>
</header>
<div class="tiktok-page">
  <aside class="tiktok-left">
    {@render navItem("home", "For You", true)}
    {@render navItem("compass", "Explore")}
    {@render navItem("users", "Following")}
    {@render navItem("users", "Friends")}
    {@render navItem("video", "LIVE")}
    {@render navItem("message", "Messages")}
    {@render navItem("user", "Profile")}
    <hr />
    <strong class="rail-label">Suggested accounts</strong>
    {@render ghostRows(4)}
  </aside>
  <section class="tiktok-feed">
    <div class="tiktok-feed-tabs" aria-hidden="true">
      <span>Following</span><strong>For You</strong>
    </div>
    <SocialPreview {model} {scheme} />
    {@render mobileNav(model, "create")}
  </section>
</div>

<style>
  .tiktok-page {
    width: 100%;
    min-height: 100dvh;
  }

  .tiktok-topbar {
    position: sticky;
    z-index: 20;
    top: 0;
    display: flex;
    align-items: center;
    background: var(--page-surface);
  }

  .tiktok-brand {
    display: flex;
    align-items: center;
    gap: 0.3rem;
  }

  .tiktok-left hr {
    width: 100%;
    border: 0;
    border-top: 1px solid var(--page-border);
  }

  .tiktok-topbar {
    min-height: 3.75rem;
    gap: 2rem;
    border-bottom: 1px solid var(--page-border);
    padding: 0 1.5rem;
  }

  .tiktok-brand :global(svg) {
    width: 1.85rem;
    height: 1.85rem;
  }

  .tiktok-brand strong {
    font-size: 1.35rem;
    letter-spacing: -0.06em;
  }

  .tiktok-topbar > :global(.native-search) {
    width: min(31rem, 42vw);
    margin-inline: auto;
  }

  .tiktok-topbar .upload {
    display: flex;
    min-height: 2.25rem;
    align-items: center;
    gap: 0.35rem;
    border: 1px solid var(--page-border);
    padding: 0 0.8rem;
    font-size: 0.78rem;
    font-weight: 700;
  }

  .tiktok-topbar .upload :global(svg) {
    width: 1rem;
    height: 1rem;
    padding: 0;
    background: transparent;
  }

  .tiktok-page {
    display: grid;
    grid-template-columns: 15rem minmax(0, 1fr);
  }

  .tiktok-left {
    position: sticky;
    top: 3.75rem;
    height: calc(100dvh - 3.75rem);
    padding: 1rem 0.75rem;
  }

  .tiktok-left :global(.nav-item) {
    min-height: 3rem;
    border-radius: 0.35rem;
    font-size: 0.94rem;
  }

  .tiktok-left :global(.nav-item.active) {
    color: var(--openpost-preview-accent-tiktok);
  }

  .rail-label {
    display: block;
    padding: 0.8rem 1rem 0;
    color: var(--page-muted);
    font-size: 0.72rem;
  }

  .tiktok-feed {
    position: relative;
    display: grid;
    min-height: calc(100dvh - 3.75rem);
    place-items: center;
    padding: 1rem 5rem 1rem 1rem;
  }

  .tiktok-feed-tabs {
    position: absolute;
    z-index: 3;
    top: 1rem;
    left: 50%;
    display: flex;
    gap: 1.25rem;
    transform: translateX(-50%);
    font-size: 0.78rem;
  }

  .tiktok-feed-tabs span {
    color: var(--page-muted);
  }

  .tiktok-feed-tabs strong {
    padding-bottom: 0.35rem;
    border-bottom: 2px solid var(--page-fg);
  }

  @container social-page (max-width: 68rem) {
    .tiktok-page {
      grid-template-columns: 5rem minmax(0, 1fr);
    }

    .tiktok-left :global(.nav-item) {
      display: grid;
      justify-items: center;
      gap: 0.15rem;
      padding: 0.35rem 0;
      font-size: 0.58rem;
    }

    .tiktok-left :global(.nav-item > span) {
      width: auto;
    }

    .tiktok-left hr,
    .tiktok-left .rail-label,
    .tiktok-left :global(.ghost-rows) {
      display: none;
    }
  }

  @container social-page (max-width: 52rem) {
    .tiktok-topbar > :global(.native-search) {
      display: none;
    }

    .tiktok-feed {
      padding-right: 1rem;
    }
  }

  @container social-page (max-width: 40rem) {
    .tiktok-feed {
      display: flex;
      flex-direction: column;
      min-height: 100dvh;
    }

    .tiktok-page {
      display: block;
    }

    .tiktok-left {
      display: none;
    }

    .tiktok-topbar {
      padding-inline: 0.75rem;
    }

    .tiktok-brand strong {
      display: none;
    }

    .tiktok-topbar .upload {
      display: none;
    }

    .tiktok-feed {
      min-height: calc(100dvh - 3.75rem);
      padding: 0;
    }

    .tiktok-feed-tabs {
      top: 0.8rem;
      color: #fff;
      text-shadow: 0 1px 2px #000;
    }
  }

  :global(.preview-page[data-preview-shell="tiktok"]) {
    --page-bg: light-dark(#fff, #121212);
    --page-surface: var(--page-bg);
    --page-fg: light-dark(#161823, #f1f1f1);
    --page-muted: light-dark(#646570, #aaa);
    --page-border: light-dark(#e5e5e5, #303030);
    --page-soft: light-dark(#f2f2f2, #272727);
    font-family: TikTokFont, Arial, sans-serif;
  }
</style>
