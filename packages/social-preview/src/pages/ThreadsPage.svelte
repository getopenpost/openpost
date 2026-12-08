<script lang="ts">
  import Send from "@lucide/svelte/icons/send";
  import Home from "@lucide/svelte/icons/house";
  import Search from "@lucide/svelte/icons/search";
  import Plus from "@lucide/svelte/icons/plus";
  import Heart from "@lucide/svelte/icons/heart";
  import User from "@lucide/svelte/icons/user-round";
  import Menu from "@lucide/svelte/icons/menu";
  import Compass from "@lucide/svelte/icons/compass";
  import Bookmark from "@lucide/svelte/icons/bookmark";
  import MessageCircle from "@lucide/svelte/icons/message-circle";
  import MoreHorizontal from "@lucide/svelte/icons/ellipsis";
  import PlatformGlyph from "../PlatformGlyph.svelte";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
  const platform = $derived(model.platform);
</script>

<div class="native-page threads">
  <aside class="threads-rail" aria-hidden="true">
    <header><strong>Threads</strong><Menu /></header>
    <div class="threads-primary">
      <div><Home /><strong>For you</strong></div>
      <div><Plus /><span>New thread</span></div>
      <div><Search /><span>Search</span></div>
    </div>
    <div>
      <div><MessageCircle /><span>Messages</span></div>
      <div><Heart /><span>Activity</span></div>
      <div><User /><span>Profile</span></div>
      <div><Compass /><span>Insights</span></div>
    </div>
    <small>Other feeds</small>
    <div>
      <div><User /><span>Following</span></div>
      <div><Bookmark /><span>Saved</span></div>
      <div><Heart /><span>Liked</span></div>
      <div><MessageCircle /><span>Ghost posts</span></div>
      <div><Bookmark /><span>Archive</span></div>
    </div>
  </aside>
  <div class="threads-column">
    <header class="threads-mobile-heading" aria-hidden="true">
      <Menu /><PlatformGlyph platform="threads" /><Search />
    </header>
    <div class="threads-mobile-tabs" aria-hidden="true">
      <strong>For you</strong><span>Following</span>
    </div>
    <header class="threads-heading" aria-hidden="true">
      <span>For you</span><MoreHorizontal />
    </header>
    <section class="threads-feed">
      <div class="threads-composer" aria-hidden="true">
        <PreviewAvatar identity={model.identity} size={36} /><span>What's new?</span><b>Post</b>
      </div>
      <SocialPreview {model} {scheme} />
    </section>
  </div>
  <div class="bottom threads-bottom" aria-hidden="true">
    <Home /><Send /><Plus /><Heart /><User />
  </div>
</div>

<style>
  .threads {
    --native-bg: light-dark(#fafafa, #101010);
    display: grid;
    grid-template-columns: 230px minmax(0, 1fr);
  }

  .threads-rail {
    padding: 28px 16px;
    font-size: 15px;
  }

  .threads-rail header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0 12px 30px;
  }

  .threads-rail header strong {
    font-size: 25px;
  }

  .threads-rail > div {
    display: grid;
    margin-bottom: 24px;
  }

  .threads-rail > div > div {
    display: flex;
    align-items: center;
    gap: 14px;
    min-height: 48px;
    padding: 10px 14px;
  }

  .threads-rail > div > div :global(svg) {
    width: 22px;
    height: 22px;
  }

  .threads-primary > div:first-child {
    background: var(--native-soft);
    border-radius: 26px;
  }

  .threads-rail small {
    display: block;
    color: var(--native-muted);
    padding: 0 14px 12px;
  }

  .threads-column {
    width: min(100%, 640px);
    justify-self: center;
    margin-right: 76px;
  }

  .threads-mobile-heading,
  .threads-mobile-tabs {
    display: none;
  }

  .threads-heading {
    min-height: 64px;
    display: flex;
    gap: 10px;
    justify-content: space-between;
    align-items: center;
    padding: 0 24px;
    font-weight: 600;
  }

  .threads-heading :global(svg) {
    width: 20px;
    border: 1px solid var(--native-border);
    border-radius: 50%;
    padding: 2px;
  }

  .threads-feed {
    min-height: calc(100dvh - 64px);
    border: 1px solid var(--native-border);
    border-bottom: 0;
    border-radius: 24px 24px 0 0;
    overflow: hidden;
    background: var(--native-panel);
  }

  .threads-composer {
    min-height: 86px;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 20px 24px;
    border-bottom: 1px solid var(--native-border);
  }

  .threads-composer span {
    flex: 1;
    color: var(--native-muted);
  }

  .threads-composer b {
    padding: 5px 15px;
    border: 1px solid var(--native-border);
    border-radius: 10px;
  }

  .threads-feed :global(.social-preview) {
    width: 100%;
  }

  .threads-feed :global(.thread-preview),
  .threads-feed :global(.microblog-preview) {
    border: 0;
    border-radius: 0;
    max-width: none;
  }

  @container social-page (max-width: 52rem) {
    .threads {
      grid-template-columns: 76px minmax(0, 1fr);
    }

    .threads-rail {
      padding-inline: 8px;
    }

    .threads-rail header strong,
    .threads-rail span,
    .threads-rail small,
    .threads-rail > div strong {
      display: none;
    }

    .threads-column {
      margin-right: 20px;
    }
  }

  @container social-page (max-width: 40rem) {
    .threads {
      display: block;
    }

    .threads-rail {
      display: none;
    }

    .threads-column {
      width: 100%;
      margin: 0;
    }

    .threads-heading {
      display: none;
    }

    .threads-mobile-heading {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0 16px;
      height: 56px;
    }

    .threads-mobile-heading :global(svg) {
      width: 24px;
      height: 24px;
    }

    .threads-mobile-tabs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      height: 53px;
      align-items: stretch;
      border-bottom: 1px solid var(--native-border);
      text-align: center;
    }

    .threads-mobile-tabs > * {
      display: grid;
      place-items: center;
    }

    .threads-mobile-tabs strong {
      border-bottom: 2px solid var(--native-text);
    }

    .threads-mobile-tabs span {
      color: var(--native-muted);
    }

    .threads-feed {
      min-height: calc(100dvh - 165px);
    }

    .threads-feed {
      min-height: calc(100dvh - 165px);
      border: 0;
      border-radius: 0;
    }

    .threads-composer {
      display: none;
    }

    .threads :global(.bottom) {
      display: flex;
      align-items: center;
      justify-content: space-around;
      min-height: 56px;
      position: sticky;
      bottom: 0;
      background: var(--native-panel);
      border-top: 1px solid var(--native-border);
    }
  }

  @container social-page (max-width: 40rem) {
    .threads :global(.bottom) {
      margin-top: auto;
    }
  }

  .threads-feed :global(.micro-preview.platform-threads) {
    background: var(--native-panel);
    border: 0;
    border-radius: 0;
    width: 100%;
    max-width: none;
  }

  @container social-page (min-width: 68rem) {
    .threads-column {
      margin-right: 226px;
    }
  }
</style>
