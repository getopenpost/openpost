<script lang="ts">
  import "../brand-accents.css";
  import Home from "@lucide/svelte/icons/house";
  import Search from "@lucide/svelte/icons/search";
  import Plus from "@lucide/svelte/icons/plus";
  import User from "@lucide/svelte/icons/user-round";
  import Menu from "@lucide/svelte/icons/menu";
  import Bell from "@lucide/svelte/icons/bell";
  import Compass from "@lucide/svelte/icons/compass";
  import Video from "@lucide/svelte/icons/video";
  import Bookmark from "@lucide/svelte/icons/bookmark";
  import MessageCircle from "@lucide/svelte/icons/message-circle";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import { brand, search, bottom } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
</script>

<div class="native-page mastodon">
  <div class="mastodon-layout">
    <aside class="mastodon-compose" aria-hidden="true">
      {@render brand(model.platform)}{@render search("Search")}
      <div class="profile">
        <PreviewAvatar identity={model.identity} size={40} /><span
          ><strong>{model.identity.displayName}</strong><small
            >@{model.identity.handle.replace(/^@/u, "")}</small
          ></span
        >
      </div>
      <div class="compose-text">What's on your mind?</div>
      <div class="compose-tools"><Plus /><span>Publish!</span></div>
    </aside>
    <section class="mastodon-feed">
      <header class="mastodon-heading" aria-hidden="true">
        <Home /><strong>Home</strong><Menu />
      </header>
      <SocialPreview {model} {scheme} />
    </section>
    <aside class="mastodon-navigation" aria-hidden="true">
      <div class="side-row"><Home /><strong>Home</strong></div>
      <div class="side-row"><Bell /><strong>Notifications</strong></div>
      <div class="side-row"><Compass /><strong>Explore</strong></div>
      <div class="side-row"><Video /><strong>Live feeds</strong></div>
      <div class="side-row">
        <MessageCircle /><strong>Private mentions</strong>
      </div>
      <div class="side-row"><Bookmark /><strong>Bookmarks</strong></div>
      <div class="side-row"><User /><strong>Profile</strong></div>
      <hr />
      <div class="side-row"><Menu /><strong>Preferences</strong></div>
    </aside>
  </div>
  {@render bottom()}
</div>

<style>
  :global(.preview-page[data-preview-shell="mastodon"]) {
    --page-bg: light-dark(#f3f5f7, #191b22);
    --page-surface: light-dark(#fff, #282c37);
    --page-fg: light-dark(#282c37, #f5f5f7);
    --page-muted: light-dark(#606984, #9baec8);
    --page-border: light-dark(#d9e1e8, #393f4f);
    --page-soft: var(--page-surface);
  }

  .profile {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 32px;
  }

  .profile span {
    min-width: 0;
    display: grid;
  }

  .profile strong {
    overflow-wrap: anywhere;
  }

  .profile small {
    color: var(--native-muted);
  }

  @container social-page (max-width: 40rem) {
    .mastodon :global(.bottom) {
      display: flex;
      align-items: center;
      justify-content: space-around;
      min-height: 56px;
      position: sticky;
      bottom: 0;
      background: var(--native-panel);
      border-top: 1px solid var(--native-border);
    }

    .mastodon :global(.brand) {
      font-size: 19px;
    }

    .mastodon :global(.brand svg) {
      width: 27px;
      height: 27px;
    }
  }

  .mastodon {
    --mastodon-accent: light-dark(
      var(--openpost-preview-accent-mastodon-light),
      var(--openpost-preview-accent-mastodon-dark)
    );
    --native-bg: light-dark(#f9f7fc, #07060e);
    --native-panel: light-dark(#fff, #15151e);
    --native-text: light-dark(#21212c, #eeedf3);
    --native-muted: light-dark(rgb(33 33 44 / 80%), rgb(238 237 243 / 80%));
    --native-border: light-dark(rgb(112 93 214 / 20%), rgb(209 199 255 / 20%));
    --native-soft: light-dark(rgb(112 93 214 / 8%), rgb(209 199 255 / 8%));
    font-family:
      Inter,
      system-ui,
      -apple-system,
      sans-serif;
  }

  .mastodon-layout {
    display: grid;
    grid-template-columns: 285px minmax(0, 700px) 260px;
    gap: 16px;
    max-width: 1320px;
    margin: auto;
    padding: 16px;
  }

  .mastodon-compose :global(.brand) {
    color: var(--mastodon-accent);
    margin: 12px 0 28px;
  }

  .mastodon-compose :global(.search) {
    margin-bottom: 24px;
    border-radius: 4px;
  }

  .mastodon-compose .profile {
    margin-bottom: 16px;
  }

  .compose-text {
    min-height: 140px;
    background: var(--native-panel);
    color: var(--native-muted);
    border-radius: 4px 4px 0 0;
    padding: 12px;
  }

  .compose-tools {
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--native-panel);
    padding: 10px;
  }

  .compose-tools span {
    background: var(--mastodon-accent);
    color: light-dark(#fff, #15151e);
    padding: 7px 16px;
    border-radius: 999px;
    font-weight: 600;
  }

  .mastodon-feed {
    min-width: 0;
    background: var(--native-panel);
    min-height: calc(100dvh - 32px);
  }

  .mastodon-heading {
    display: flex;
    gap: 12px;
    min-height: 56px;
    align-items: center;
    padding: 16px;
    border-bottom: 1px solid var(--native-border);
  }

  .mastodon-heading strong {
    flex: 1;
    font-size: 18px;
  }

  .mastodon-heading :global(svg) {
    width: 20px;
    height: 20px;
  }

  .mastodon-navigation {
    padding-top: 12px;
  }

  .mastodon-navigation .side-row:first-child {
    color: var(--mastodon-accent);
  }

  .mastodon-feed :global(.micro-preview.platform-mastodon) {
    border: 0;
    border-radius: 0;
    max-width: none;
    width: 100%;
  }

  .mastodon-feed :global(.social-preview) {
    padding: 0;
  }

  .mastodon-feed :global(.micro-preview.platform-mastodon) {
    background: var(--native-panel);
  }

  @container social-page (max-width: 40rem) {
    .mastodon :global(.bottom) {
      margin-top: auto;
    }
  }

  @container social-page (max-width: 68rem) {
    .mastodon-layout {
      grid-template-columns: minmax(0, 700px) 240px;
      justify-content: center;
    }

    .mastodon-compose {
      display: none;
    }
  }

  @container social-page (max-width: 52rem) {
    .mastodon-layout {
      display: block;
      padding: 0;
    }

    .mastodon-navigation {
      display: none;
    }

    .mastodon-feed {
      min-height: calc(100dvh - 56px);
    }
  }
</style>
