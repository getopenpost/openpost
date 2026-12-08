<script lang="ts">
  import "../brand-accents.css";
  import Bookmark from "@lucide/svelte/icons/bookmark";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import CirclePlay from "@lucide/svelte/icons/circle-play";
  import Home from "@lucide/svelte/icons/house";
  import ImageIcon from "@lucide/svelte/icons/image";
  import Newspaper from "@lucide/svelte/icons/newspaper";
  import Search from "@lucide/svelte/icons/search";
  import PlatformGlyph from "../PlatformGlyph.svelte";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import VerifiedBadge from "../VerifiedBadge.svelte";
  import { navItem, nativeContextPost, mobileNav, searchBox } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
  const handle = $derived(model.identity.handle.replace(/^@/u, ""));
</script>

<header class="linkedin-topbar">
  <PlatformGlyph platform="linkedin" label="LinkedIn" />
  {@render searchBox("Search")}
  <nav aria-hidden="true" aria-label="LinkedIn navigation">
    {@render navItem("home", "Home", true)}
    {@render navItem("users", "My Network")}
    {@render navItem("play", "Jobs")}
    {@render navItem("message", "Messaging")}
    {@render navItem("bell", "Notifications")}
    {@render navItem("user", "Me")}
  </nav>
</header>
<div class="linkedin-page">
  <aside class="linkedin-profile">
    <div class="profile-cover"></div>
    <PreviewAvatar identity={model.identity} size={68} />
    <span class="identity-name profile-name"
      ><strong>{model.identity.displayName}</strong>{#if model.identity.verified}<VerifiedBadge
          platform="linkedin"
        />{/if}</span
    >
    <span>@{handle}</span>

    <hr />

    <hr />
    <div class="saved-row"><Bookmark /> <strong>Saved items</strong></div>
  </aside>
  <section class="linkedin-feed">
    <div class="linkedin-composer">
      <PreviewAvatar identity={model.identity} size={44} />
      <span>Start a post</span>
      <footer>
        <b><ImageIcon /> Media</b><b><CirclePlay /> Event</b><b><Newspaper /> Write article</b>
      </footer>
    </div>
    <SocialPreview {model} {scheme} />
    <div class="linkedin-divider"><span>Sort by: <b>Top</b></span></div>
    {@render nativeContextPost(
      "Product Builders",
      "Three concrete ways teams can make publishing reviews faster and clearer.",
      "var(--openpost-preview-accent-linkedin)",
      true,
    )}
  </section>
  <aside class="linkedin-news side-card">
    <h2>LinkedIn News</h2>
    {#each ["Creators rethink distribution", "Design systems keep evolving", "Teams invest in video"] as item, index (item)}
      <div class="news-item">
        <strong>{item}</strong><span>{index + 2}h ago · {index + 1},104 readers</span>
      </div>
    {/each}
    <b class="show-more">Show more <ChevronDown /></b>
  </aside>
  {@render mobileNav(model)}
</div>

<style>
  .linkedin-page {
    width: 100%;
    min-height: 100dvh;
  }

  .profile-name {
    justify-content: center;
    max-width: 100%;
  }

  .profile-name > strong {
    flex: 0 1 auto;
  }

  .linkedin-topbar {
    position: sticky;
    z-index: 20;
    top: 0;
    display: flex;
    align-items: center;
    background: var(--page-surface);
  }

  .linkedin-topbar {
    min-height: 3.3rem;
    gap: 0.5rem;
    border-bottom: 1px solid var(--page-border);
    padding-inline: max(1rem, calc((100vw - 70rem) / 2));
  }

  .linkedin-topbar > :global(svg) {
    width: 2.15rem;
    height: 2.15rem;
    color: var(--openpost-preview-accent-linkedin);
  }

  .linkedin-topbar :global(.native-search) {
    width: 17rem;
    min-height: 2.15rem;
    border-radius: 0.2rem;
  }

  .linkedin-topbar nav {
    display: flex;
    height: 100%;
    margin-left: auto;
  }

  .linkedin-topbar :global(.nav-item) {
    min-width: 5rem;
    min-height: 3.3rem;
    flex-direction: column;
    gap: 0.1rem;
    border-radius: 0;
    padding: 0.25rem 0.65rem;
    color: var(--page-muted);
    font-size: 0.65rem;
  }

  .linkedin-topbar :global(.nav-item > span) {
    height: 1.55rem;
  }

  .linkedin-topbar :global(.nav-item svg) {
    width: 1.3rem;
    height: 1.3rem;
  }

  .linkedin-topbar :global(.nav-item.active) {
    border-bottom: 2px solid var(--page-fg);
    color: var(--page-fg);
  }

  .linkedin-page {
    display: grid;
    grid-template-columns: 14.1rem minmax(0, 34.75rem) 18.75rem;
    justify-content: center;
    gap: 1.5rem;
    padding: 1.5rem 1rem;
  }

  .linkedin-profile,
  .linkedin-news {
    height: max-content;
    border: 1px solid var(--page-border);
    border-radius: 0.5rem;
    background: var(--page-surface);
  }

  .linkedin-profile {
    display: grid;
    justify-items: center;
    overflow: hidden;
    padding-bottom: 1rem;
    text-align: center;
  }

  .profile-cover {
    width: 100%;
    height: 3.6rem;
    background: light-dark(#a0b4b7, #38434f);
  }

  .linkedin-profile :global(.preview-avatar) {
    margin-top: -2rem;
    border: 2px solid var(--page-surface);
  }

  .linkedin-profile strong {
    margin-top: 0.45rem;
    font-size: 0.9rem;
  }

  .linkedin-profile span {
    color: var(--page-muted);
    font-size: 0.72rem;
  }

  .linkedin-profile hr {
    width: 100%;
    margin: 0.7rem 0;
    border: 0;
    border-top: 1px solid var(--page-border);
  }

  .saved-row {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 0.5rem;
    padding: 0 0.8rem;
    text-align: left;
  }

  .saved-row :global(svg) {
    width: 0.9rem;
    height: 0.9rem;
  }

  .saved-row strong {
    margin: 0;
    font-size: 0.7rem;
  }

  .linkedin-feed {
    display: grid;
    min-width: 0;
    align-content: start;
    gap: 1rem;
  }

  .linkedin-composer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.65rem;
    border: 1px solid var(--page-border);
    border-radius: 0.5rem;
    background: var(--page-surface);
    padding: 0.75rem 1rem;
  }

  .linkedin-composer span {
    min-height: 2.8rem;
    display: flex;
    flex: 1;
    align-items: center;
    border: 1px solid var(--page-muted);
    border-radius: 999px;
    color: var(--page-muted);
    padding: 0 1rem;
    font-size: 0.8rem;
    font-weight: 600;
  }

  .linkedin-composer footer {
    display: flex;
    width: 100%;
    justify-content: space-around;
    border-top: 1px solid var(--page-border);
    padding-top: 0.6rem;
  }

  .linkedin-composer footer b {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--page-muted);
    font-size: 0.68rem;
  }

  .linkedin-composer footer :global(svg) {
    width: 1.15rem;
    height: 1.15rem;
  }

  .linkedin-composer footer b:first-child :global(svg) {
    color: #378fe9;
  }

  .linkedin-divider {
    height: 0.5rem;
    position: relative;
    border-top: 1px solid var(--page-border);
  }

  .linkedin-divider span {
    position: absolute;
    top: -0.45rem;
    right: 0;
    background: var(--page-bg);
    color: var(--page-muted);
    padding-left: 0.5rem;
    font-size: 0.62rem;
  }

  .news-item {
    display: grid;
    gap: 0.2rem;
    padding: 0.45rem 1rem;
  }

  .news-item strong {
    font-size: 0.78rem;
  }

  .news-item span {
    color: var(--page-muted);
    font-size: 0.66rem;
  }

  .show-more {
    display: flex;
    align-items: center;
    gap: 0.2rem;
    color: var(--page-muted);
    padding: 0.7rem 1rem 1rem;
    font-size: 0.72rem;
  }

  .show-more :global(svg) {
    width: 0.9rem;
    height: 0.9rem;
  }

  :global([data-preview-shell="linkedin"]) :global(.context-post) {
    border: 1px solid var(--page-border);
    border-radius: 0.5rem;
    background: var(--page-surface);
  }

  @container social-page (max-width: 68rem) {
    .linkedin-page {
      grid-template-columns: minmax(0, 34.75rem) 18rem;
    }

    .linkedin-profile {
      display: none;
    }

    .linkedin-topbar :global(.native-search) {
      width: 12rem;
    }
  }

  @container social-page (max-width: 52rem) {
    .linkedin-news {
      display: none;
    }

    .linkedin-page {
      grid-template-columns: minmax(0, 34.75rem);
    }

    .linkedin-topbar :global(.native-search) {
      display: none;
    }

    .linkedin-topbar nav :global(.nav-item) {
      min-width: 3.2rem;
    }

    .linkedin-topbar nav :global(.nav-item strong) {
      display: none;
    }
  }

  @container social-page (max-width: 40rem) {
    .linkedin-page {
      display: flex;
      flex-direction: column;
      min-height: 100dvh;
    }

    .linkedin-topbar {
      padding-inline: 0.65rem;
    }

    .linkedin-topbar nav :global(.nav-item:nth-child(n + 5)) {
      display: none;
    }

    .linkedin-page {
      display: flex;
      flex-direction: column;
    }

    .linkedin-composer {
      display: none;
    }

    .linkedin-feed {
      gap: 0;
    }
  }

  :global(.preview-page[data-preview-shell="linkedin"]) {
    --page-bg: light-dark(#f4f2ee, #000);
    --page-surface: light-dark(#fff, #1b1f23);
    --page-fg: rgb(0 0 0 / 90%);
    --page-muted: rgb(0 0 0 / 60%);
    --page-border: light-dark(#e0dfdc, #38434f);
    --page-soft: light-dark(#eef3f8, #2a2e33);
    font-family: -apple-system, system-ui, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
</style>
