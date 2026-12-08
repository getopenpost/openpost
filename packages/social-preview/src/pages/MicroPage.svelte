<script lang="ts">
  import "../brand-accents.css";
  import Heart from "@lucide/svelte/icons/heart";
  import Home from "@lucide/svelte/icons/house";
  import ImageIcon from "@lucide/svelte/icons/image";
  import MessageCircle from "@lucide/svelte/icons/message-circle";
  import MoreHorizontal from "@lucide/svelte/icons/ellipsis";
  import Plus from "@lucide/svelte/icons/plus";
  import Repeat2 from "@lucide/svelte/icons/repeat-2";
  import Search from "@lucide/svelte/icons/search";
  import Share2 from "@lucide/svelte/icons/share-2";
  import Settings from "@lucide/svelte/icons/settings";
  import Smile from "@lucide/svelte/icons/smile";
  import { platformNames } from "../model";
  import PlatformGlyph from "../PlatformGlyph.svelte";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import VerifiedBadge from "../VerifiedBadge.svelte";
  import { navItem, followRow, mobileNav, searchBox } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
  const platformName = $derived(platformNames[model.platform]);
  const handle = $derived(model.identity.handle.replace(/^@/u, ""));
</script>

{#snippet feedPost(name: string, account: string, text: string, tone: string)}
  <article class="context-post" aria-hidden="true">
    <i style={`--avatar-tone: ${tone}`}>{name.slice(0, 1)}</i>
    <div>
      <header>
        <strong>{name}</strong><span>@{account} · 2h</span><MoreHorizontal />
      </header>
      <p>{text}</p>
      <footer>
        <span><MessageCircle /> 12</span><span><Repeat2 /> 4</span><span><Heart /> 86</span><span
          ><Share2 /></span
        >
      </footer>
    </div>
  </article>
{/snippet}

<div class="micro-page">
  <aside class="micro-left">
    <div class="brand-mark">
      <PlatformGlyph platform={model.platform} label={platformName} />
    </div>
    <nav aria-hidden="true" aria-label={`${platformName} navigation`}>
      {@render navItem("home", "Home", true)}
      {@render navItem("search", model.platform === "bluesky" ? "Search" : "Explore")}
      {@render navItem("bell", "Notifications")}
      {@render navItem("message", model.platform === "x" ? "Chat" : "Messages")}
      {#if model.platform === "bluesky"}
        {@render navItem("hash", "Feeds")}
        {@render navItem("bookmark", "Saved")}
      {:else}
        {@render navItem("compass", "Grok")}
        {@render navItem("history", "History")}
        {@render navItem("news", "Creator Studio")}
        {@render navItem("at", "Premium")}
      {/if}
      {@render navItem("user", "Profile")}
      {@render navItem("settings", model.platform === "x" ? "More" : "Settings")}
    </nav>
    <div class="compose-button">
      <Plus aria-hidden="true" /><span>{model.platform === "x" ? "Post" : "New post"}</span>
    </div>
    <div class="rail-profile">
      <PreviewAvatar identity={model.identity} size={40} />
      <span
        ><span class="identity-name"
          ><strong>{model.identity.displayName}</strong>{#if model.identity.verified}<VerifiedBadge
              platform={model.platform}
            />{/if}</span
        ><small>@{handle}</small></span
      >
      <MoreHorizontal aria-hidden="true" />
    </div>
  </aside>

  <section class="micro-center">
    <header class="micro-mobile-header">
      <PreviewAvatar identity={model.identity} size={32} />
      <PlatformGlyph platform={model.platform} label={platformName} />
      {#if model.platform === "x"}
        <Settings />
      {:else}
        <MessageCircle />
      {/if}
    </header>
    <header class="column-header">
      <div>
        <h2>Home</h2>
      </div>

      {#if model.platform === "bluesky"}<Settings aria-hidden="true" />{/if}
      {#if model.platform === "x"}<span class="feed-settings"><Settings /></span>{/if}
    </header>
    {#if model.platform === "x" || model.platform === "bluesky"}
      <div class="feed-tabs" aria-hidden="true">
        <strong>{model.platform === "bluesky" ? "Following" : "For you"}</strong>
        <span>{model.platform === "bluesky" ? "Discover" : "Following"}</span>
      </div>
    {/if}
    <div class="micro-composer" aria-hidden="true">
      <PreviewAvatar identity={model.identity} size={40} />
      <span>
        {model.platform === "bluesky" ? "What's up?" : "What’s happening?"}
      </span>
      <div>
        <ImageIcon />
        <Smile />
      </div>
      <b>Post</b>
    </div>
    <div class="platform-post-stage">
      <SocialPreview {model} {scheme} />
    </div>
    {@render feedPost(
      "Maya Chen",
      "mayac",
      "The best product updates show the work and make the next step obvious.",
      "#7c3aed",
    )}
    {@render feedPost(
      "Open Design",
      "opendesign",
      "A practical look at accessible interface patterns for publishing tools.",
      "#0f766e",
    )}
  </section>

  <aside class="micro-right">
    {@render searchBox(`Search ${platformName}`)}
    <section class="side-card">
      <h2>
        {model.platform === "bluesky" ? "Discover new feeds" : "What’s happening"}
      </h2>
      {#each ["Interface design", "Creator tools", "Open source"] as topic, index (topic)}
        <div class="topic">
          <span
            >{model.platform === "bluesky"
              ? "Popular with friends"
              : index === 0
                ? "Trending now"
                : "Popular"}</span
          >
          <strong>{topic}</strong>
          <small>{`${index + 1}.2K posts`}</small>
        </div>
      {/each}
      <span class="side-more" aria-hidden="true">Show more</span>
    </section>
    <section class="side-card follow-card">
      <h2>Who to follow</h2>
      {@render followRow("OpenPost Image Editor Notes", "studionotes", "#2563eb")}
      {@render followRow("Ari Santos", "arisantos", "#db2777")}
      {@render followRow("The Web", "theweb", "#ca8a04")}
    </section>
    <p class="native-footer" aria-hidden="true">Terms · Privacy · Accessibility · Help · © 2026</p>
  </aside>
  {@render mobileNav(model)}
</div>

<style>
  .micro-mobile-header {
    display: none;
  }

  .micro-page {
    width: 100%;
    min-height: 100dvh;
  }

  .micro-page {
    display: grid;
    grid-template-columns: minmax(12rem, 17.25rem) minmax(0, 37.5rem) minmax(18rem, 22rem);
    justify-content: center;
    font-family:
      -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }

  .micro-left,
  .micro-right {
    position: sticky;
    top: 0;
    height: 100dvh;
    padding: 0.75rem 1rem;
  }

  .micro-left {
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--page-border);
  }

  .micro-left nav {
    display: grid;
    gap: 0.15rem;
    margin-top: 0.4rem;
  }

  .compose-button {
    display: flex;
    min-height: 3.25rem;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    margin-top: 0.7rem;
    border-radius: 999px;
    background: var(--page-accent, var(--openpost-preview-accent-x));
    color: #fff;
    font-size: 0.95rem;
    font-weight: 700;
  }

  .compose-button :global(svg) {
    width: 1.2rem;
    height: 1.2rem;
  }

  .rail-profile {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 0.65rem;
  }

  .rail-profile {
    margin-top: auto;
    padding: 0.7rem;
  }

  .rail-profile > span {
    display: grid;
    min-width: 0;
  }

  .rail-profile strong,
  .rail-profile small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rail-profile strong {
    font-size: 0.82rem;
  }

  .rail-profile small {
    color: var(--page-muted);
    font-size: 0.74rem;
  }

  .rail-profile > :global(svg) {
    width: 1rem;
    height: 1rem;
    margin-left: auto;
  }

  .micro-center {
    min-width: 0;
    border-right: 1px solid var(--page-border);
  }

  .column-header {
    position: sticky;
    z-index: 5;
    top: 0;
    display: flex;
    min-height: 3.35rem;
    align-items: center;
    justify-content: space-between;
    border-bottom: 1px solid var(--page-border);
    background: color-mix(in srgb, var(--page-bg) 92%, transparent);
    padding: 0 1rem;
    backdrop-filter: blur(10px);
  }

  .column-header h2 {
    margin: 0;
    font-size: 1.1rem;
    line-height: 1.2;
  }

  .column-header span {
    color: var(--page-muted);
    font-size: 0.72rem;
  }

  .column-header > :global(svg),
  .feed-settings :global(svg) {
    width: 1.15rem;
    height: 1.15rem;
  }

  .platform-post-stage {
    display: grid;
    width: 100%;
    place-items: stretch;
  }

  .platform-post-stage :global(.social-preview) {
    place-items: stretch;
  }

  .platform-post-stage :global(.micro-preview) {
    width: 100%;
    max-width: none;
    border-inline: 0;
  }

  .feed-tabs {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    min-height: 3.25rem;
    border-bottom: 1px solid var(--page-border);
    color: var(--page-muted);
    text-align: center;
  }

  .feed-tabs > * {
    position: relative;
    display: grid;
    place-items: center;
    font-size: 0.78rem;
  }

  .feed-tabs strong {
    color: var(--page-fg);
  }

  .feed-tabs strong::after {
    position: absolute;
    bottom: 0;
    width: 3.5rem;
    height: 0.25rem;
    border-radius: 999px;
    background: var(--page-accent);
    content: "";
  }

  .micro-composer {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.7rem;
    min-height: 7.25rem;
    border-bottom: 1px solid var(--page-border);
    padding: 0.75rem 1rem;
  }

  .micro-composer > span {
    align-self: start;
    color: var(--page-muted);
    padding-top: 0.55rem;
    font-size: 1rem;
  }

  .micro-composer > div {
    display: flex;
    grid-column: 2;
    gap: 0.7rem;
    color: var(--page-accent);
  }

  .micro-composer > div :global(svg) {
    width: 1.1rem;
    height: 1.1rem;
  }

  .micro-composer > b {
    grid-row: 1 / span 2;
    grid-column: 3;
    border-radius: 999px;
    background: var(--page-fg);
    color: var(--page-bg);
    padding: 0.48rem 0.9rem;
    font-size: 0.75rem;
  }

  :global([data-preview-shell="bluesky"]) .micro-composer > b {
    background: #0066ff;
    color: #fff;
  }

  .micro-right {
    padding-left: 1.7rem;
  }

  .topic {
    display: grid;
    gap: 0.15rem;
    padding: 0.7rem 1rem;
  }

  .topic span,
  .topic small {
    color: var(--page-muted);
    font-size: 0.68rem;
  }

  .topic strong {
    font-size: 0.82rem;
  }

  .side-card > .side-more {
    display: block;
    color: var(--page-accent);
    padding: 0.8rem 1rem 1rem;
    font-size: 0.75rem;
    text-decoration: none;
  }

  .context-post > i {
    display: grid;
    width: 2.5rem;
    height: 2.5rem;
    flex: 0 0 auto;
    place-items: center;
    border-radius: 50%;
    background: var(--avatar-tone);
    color: #fff;
    font-size: 0.78rem;
    font-style: normal;
    font-weight: 700;
  }

  .context-post > div {
    min-width: 0;
  }

  :global([data-preview-shell="bluesky"]) .brand-mark {
    color: var(--openpost-preview-accent-bluesky);
  }

  @container social-page (max-width: 68rem) {
    .micro-page {
      grid-template-columns: 5rem minmax(0, 37.5rem) minmax(16rem, 20rem);
    }

    .micro-left {
      align-items: center;
      padding-inline: 0.4rem;
    }

    .micro-left :global(.nav-item) {
      width: 3.2rem;
      justify-content: center;
      padding: 0;
    }

    .micro-left :global(.nav-item strong),
    .micro-left .compose-button span,
    .micro-left .rail-profile > span,
    .micro-left .rail-profile > :global(svg) {
      display: none;
    }

    .micro-left .compose-button {
      width: 3.1rem;
    }
  }

  @container social-page (max-width: 52rem) {
    .micro-page {
      grid-template-columns: 4.25rem minmax(0, 37.5rem);
    }

    .micro-right {
      display: none;
    }
  }

  @container social-page (max-width: 40rem) {
    .micro-page {
      display: flex;
      flex-direction: column;
      min-height: 100dvh;
    }

    .micro-left {
      display: none;
    }

    .micro-center {
      border: 0;
      padding-bottom: 3.75rem;
    }

    .micro-mobile-header {
      display: grid;
      min-height: 3.35rem;
      grid-template-columns: 1fr auto 1fr;
      align-items: center;
      border-bottom: 1px solid var(--page-border);
      padding: 0 0.9rem;
    }

    .micro-mobile-header > :global(svg) {
      width: 1.4rem;
      height: 1.4rem;
      justify-self: center;
    }

    .micro-mobile-header > :global(svg):last-child {
      width: 1.15rem;
      height: 1.15rem;
      justify-self: end;
    }

    .column-header {
      position: static;
      min-height: 2.8rem;
      justify-content: center;
    }

    .column-header > :global(svg),
    .feed-settings {
      display: none;
    }

    .column-header h2 {
      font-size: 0.9rem;
    }

    .micro-composer {
      display: none;
    }
  }

  :global(.preview-page[data-preview-shell="x"]) {
    font-family:
      TwitterChirp,
      -apple-system,
      BlinkMacSystemFont,
      "Segoe UI",
      Roboto,
      Helvetica,
      Arial,
      sans-serif;
  }

  :global(.preview-page[data-preview-shell="bluesky"]) {
    --page-bg: light-dark(#fff, #000);
    --page-fg: light-dark(#000, #fff);
    --page-muted: light-dark(#405168, #a5b2c5);
    --page-border: light-dark(#dce2ea, #232e3e);
    --page-soft: light-dark(#f9fafb, #111822);
    --page-accent: var(--openpost-preview-accent-bluesky);
    --page-surface: var(--page-bg);
    font-family:
      InterVariable,
      Inter,
      system-ui,
      -apple-system,
      BlinkMacSystemFont,
      "Segoe UI",
      Roboto,
      Helvetica,
      Arial,
      sans-serif;
  }

  :global([data-preview-shell="x"]) .column-header {
    display: none;
  }

  :global([data-preview-shell="x"]) .compose-button {
    background: var(--page-fg);
    color: var(--page-bg);
  }

  :global([data-preview-shell="x"]) :global(.nav-item) {
    font-size: 20px;
  }

  :global([data-preview-shell="x"]) :global(.nav-item:not(.active) strong) {
    font-weight: 400;
  }
</style>
