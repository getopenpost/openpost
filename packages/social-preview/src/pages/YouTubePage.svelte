<script lang="ts">
  import Bell from "@lucide/svelte/icons/bell";
  import Home from "@lucide/svelte/icons/house";
  import Menu from "@lucide/svelte/icons/menu";
  import Mic from "@lucide/svelte/icons/mic";
  import Search from "@lucide/svelte/icons/search";
  import Video from "@lucide/svelte/icons/video";
  import PlatformGlyph from "../PlatformGlyph.svelte";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import { navItem, mobileNav, searchBox } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
</script>

<header class="youtube-topbar">
  <Menu aria-hidden="true" />
  <div class="youtube-brand">
    <PlatformGlyph platform="youtube" label="YouTube" /><strong>YouTube</strong>
  </div>
  <div class="youtube-search">
    {@render searchBox("Search")}<span aria-hidden="true"><Search /></span><span><Mic /></span>
  </div>
  <div class="top-actions">
    <Video /><Bell /><PreviewAvatar identity={model.identity} size={34} />
  </div>
</header>
<div class="youtube-page">
  <aside class="youtube-left">
    {@render navItem("home", "Home", true)}
    {@render navItem("play", "Shorts")}
    {@render navItem("video", "Subscriptions")}
    <hr />
    {@render navItem("user", "You")}
    {@render navItem("bookmark", "Playlists")}
    {@render navItem("history", "History")}
  </aside>
  <section class={["youtube-watch", model.format === "short" && "shorts-view"]}>
    <div class="youtube-main">
      <div class="youtube-chips" aria-hidden="true">
        <b>All</b><span>From your search</span><span>Related</span><span>Recently uploaded</span>
      </div>
      <SocialPreview {model} {scheme} />
    </div>
    <aside class="recommendations">
      {#each Array(7) as _, index (index)}
        <div class="recommendation" aria-hidden="true">
          <i><span>{index + 2}:14</span></i>
          <div>
            <strong
              >{[
                "A practical guide to better social video",
                "Build a repeatable publishing workflow",
                "The creator tools worth knowing",
                "Designing clear content systems",
                "How small teams publish consistently",
                "Behind the scenes: launch day",
                "Weekly product and design notes",
              ][index]}</strong
            ><small>OpenPost Image Editor</small><small
              >{index + 3}K views · {index + 1} days ago</small
            >
          </div>
        </div>
      {/each}
    </aside>
    {@render mobileNav(model)}
  </section>
</div>

<style>
  .youtube-page {
    width: 100%;
    min-height: 100dvh;
  }

  .youtube-topbar {
    position: sticky;
    z-index: 20;
    top: 0;
    display: flex;
    align-items: center;
    background: var(--page-surface);
  }

  .youtube-topbar {
    min-height: 3.5rem;
    gap: 1rem;
    padding: 0 1.25rem;
  }

  .youtube-topbar > :global(svg) {
    width: 1.5rem;
    height: 1.5rem;
  }

  .youtube-brand {
    display: flex;
    align-items: center;
    gap: 0.3rem;
  }

  .youtube-brand :global(svg) {
    width: 1.8rem;
    height: 1.8rem;
    color: #f00;
  }

  .youtube-brand strong {
    font-size: 1.15rem;
    letter-spacing: -0.06em;
  }

  .youtube-search {
    display: flex;
    max-width: 42rem;
    flex: 1;
    align-items: center;
    margin-inline: auto;
  }

  .youtube-search :global(.native-search) {
    flex: 1;
    min-height: 2.5rem;
    border: 1px solid var(--page-border);
    border-radius: 999px 0 0 999px;
    background: var(--page-surface);
  }

  .youtube-search > span:first-of-type {
    width: 4rem;
    height: 2.5rem;
    display: grid;
    place-items: center;
    border: 1px solid var(--page-border);
    border-left: 0;
    border-radius: 0 999px 999px 0;
    background: var(--page-soft);
    color: inherit;
  }

  .youtube-search > span:first-of-type :global(svg),
  .youtube-search > span :global(svg) {
    width: 1.2rem;
    height: 1.2rem;
  }

  .youtube-search > span {
    display: grid;
    width: 2.5rem;
    height: 2.5rem;
    margin-left: 0.75rem;
    place-items: center;
    border-radius: 50%;
    background: var(--page-soft);
  }

  .youtube-page {
    display: grid;
    grid-template-columns: 5rem minmax(0, 1fr);
  }

  .youtube-left {
    position: sticky;
    top: 3.5rem;
    display: grid;
    height: calc(100dvh - 3.5rem);
    align-content: start;
    padding: 0.75rem;
  }

  .youtube-left :global(.nav-item) {
    display: grid;
    justify-items: center;
    gap: 0.15rem;
    min-height: 2.5rem;
    border-radius: 0.65rem;
    padding: 0.35rem 0;
    font-size: 0.58rem;
  }

  .youtube-left :global(.nav-item > span) {
    width: auto;
  }

  .youtube-left :global(.nav-item.active) {
    background: var(--page-soft);
  }

  .youtube-left hr {
    display: none;
  }

  .youtube-watch {
    display: grid;
    grid-template-columns: minmax(0, 51rem) minmax(18rem, 25rem);
    justify-content: center;
    gap: 1.5rem;
    padding: 1.5rem 1.5rem 3rem;
  }

  .youtube-watch.shorts-view {
    grid-template-columns: minmax(22rem, 28rem) minmax(18rem, 24rem);
  }

  .youtube-main {
    min-width: 0;
  }

  .youtube-chips {
    display: flex;
    gap: 0.5rem;
    overflow: hidden;
    margin-bottom: 0.75rem;
    white-space: nowrap;
  }

  .youtube-chips > * {
    border-radius: 0.45rem;
    background: var(--page-soft);
    padding: 0.45rem 0.75rem;
    font-size: 0.72rem;
  }

  .youtube-chips > b {
    background: var(--page-fg);
    color: var(--page-bg);
  }

  .recommendations {
    display: grid;
    align-content: start;
    gap: 0.55rem;
  }

  .recommendation {
    display: grid;
    grid-template-columns: 10.5rem minmax(0, 1fr);
    gap: 0.5rem;
  }

  .recommendation > i {
    position: relative;
    aspect-ratio: 16 / 9;
    border-radius: 0.5rem;
    background: var(--page-border);
  }

  .recommendation > i span {
    position: absolute;
    right: 0.25rem;
    bottom: 0.25rem;
    border-radius: 0.2rem;
    background: rgb(0 0 0 / 72%);
    color: white;
    padding: 0.12rem 0.25rem;
    font-size: 0.62rem;
  }

  .recommendation > div {
    display: grid;
    align-content: start;
    gap: 0.4rem;
    padding-top: 0.25rem;
  }

  .recommendation strong {
    display: -webkit-box;
    overflow: hidden;
    font-size: 0.75rem;
    line-height: 1.35;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }

  .recommendation small {
    color: var(--page-muted);
    font-size: 0.68rem;
  }

  @container social-page (max-width: 68rem) {
    .youtube-watch {
      grid-template-columns: minmax(0, 51rem);
    }

    .youtube-watch .recommendations {
      display: none;
    }
  }

  @container social-page (max-width: 52rem) {
    .youtube-search {
      justify-content: flex-end;
    }

    .youtube-search :global(.native-search),
    .youtube-search > span:first-of-type {
      display: none;
    }
  }

  @container social-page (max-width: 40rem) {
    .youtube-watch {
      display: flex;
      flex-direction: column;
      min-height: 100dvh;
    }

    .youtube-watch {
      min-height: calc(100dvh - 3.5rem);
    }

    .youtube-page {
      display: block;
    }

    .youtube-left {
      display: none;
    }

    .youtube-topbar {
      padding-inline: 0.75rem;
    }

    .youtube-brand strong {
      display: none;
    }

    .youtube-topbar .top-actions > :global(svg):first-child {
      display: none;
    }

    .youtube-watch,
    .youtube-watch.shorts-view {
      display: flex;
      flex-direction: column;
      padding: 0;
    }

    .youtube-chips {
      padding: 0.65rem 0.75rem 0;
    }
  }

  :global(.preview-page[data-preview-shell="youtube"]) {
    --page-bg: light-dark(#fff, #0f0f0f);
    --page-surface: var(--page-bg);
    --page-fg: light-dark(#0f0f0f, #f1f1f1);
    --page-muted: light-dark(#606060, #aaa);
    --page-border: light-dark(#e5e5e5, #303030);
    --page-soft: light-dark(#f2f2f2, #272727);
    font-family: Roboto, Arial, sans-serif;
  }
</style>
