<script lang="ts">
  import "../brand-accents.css";
  import Home from "@lucide/svelte/icons/house";
  import Plus from "@lucide/svelte/icons/plus";
  import Search from "@lucide/svelte/icons/search";
  import User from "@lucide/svelte/icons/user-round";
  import Video from "@lucide/svelte/icons/video";
  import PlatformGlyph from "../PlatformGlyph.svelte";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import VerifiedBadge from "../VerifiedBadge.svelte";
  import { mobileNav, navItem, ghostRows, followRow, searchBox } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
  const handle = $derived(model.identity.handle.replace(/^@/u, ""));
</script>

<div class="instagram-page">
  <aside class="instagram-left">
    <div class="instagram-wordmark">Instagram</div>
    <div class="brand-mark compact-logo">
      <PlatformGlyph platform="instagram" />
    </div>
    <nav aria-hidden="true" aria-label="Instagram navigation">
      {@render navItem("home", "Home", true)}
      {@render navItem("search", "Search")}
      {@render navItem("compass", "Explore")}
      {@render navItem("video", "Reels")}
      {@render navItem("message", "Messages")}
      {@render navItem("bell", "Notifications")}
      {@render navItem("plus", "Create")}
      {@render navItem("user", "Profile")}
    </nav>
    {@render navItem("settings", "More")}
  </aside>
  <section
    class={["instagram-feed", (model.format === "story" || model.format === "reel") && "immersive"]}
  >
    <header class="instagram-mobile-header">
      <strong>Instagram</strong>
      {@render searchBox("Search")}
    </header>
    {#if model.format === "post"}
      <div class="story-strip" aria-hidden="true">
        {#each Array(6) as _, index (index)}
          <div>
            <i></i><span>{index === 0 ? "Your story" : `profile_${index}`}</span>
          </div>
        {/each}
      </div>
    {/if}
    <SocialPreview {model} {scheme} />
    {#if model.format === "post"}{@render ghostRows(2)}{/if}
  </section>
  {#if model.format === "post"}
    <aside class="instagram-right">
      <div class="account-row">
        <PreviewAvatar identity={model.identity} size={44} /><span
          ><span class="identity-name"
            ><strong>{handle}</strong>{#if model.identity.verified}<VerifiedBadge
                platform={model.platform}
              />{/if}</span
          ><small>{model.identity.displayName}</small></span
        ><b>Switch</b>
      </div>
      <div class="suggested-heading">
        <h2>Suggested for you</h2>
        <b>See all</b>
      </div>
      {@render followRow("OpenPost Image Editor Notes", "studionotes", "#2563eb")}
      {@render followRow("Maya Chen", "mayac", "#7c3aed")}
      {@render followRow("Open Design", "opendesign", "#0f766e")}
      <p class="native-footer" aria-hidden="true">
        About · Help · Press · API · Jobs · Privacy · Terms
      </p>
    </aside>
  {/if}
  {@render mobileNav(model, "glyphs")}
</div>

<style>
  .instagram-mobile-header {
    display: none;
  }

  .instagram-page {
    width: 100%;
    min-height: 100dvh;
  }

  .account-row {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 0.65rem;
  }

  .account-row > span {
    display: grid;
    min-width: 0;
  }

  .account-row strong,
  .account-row small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .instagram-page {
    display: grid;
    grid-template-columns: 4.5rem minmax(30rem, 44rem) minmax(15rem, 20rem);
    justify-content: start;
    gap: 1.5rem;
  }

  @container social-page (min-width: 68rem) {
    .instagram-page {
      grid-template-columns: 14.75rem minmax(30rem, 44rem) minmax(15rem, 20rem);
    }

    .instagram-left {
      align-items: stretch;
      padding-inline: 0.75rem;
    }
  }

  .instagram-left {
    position: sticky;
    top: 0;
    display: flex;
    height: 100dvh;
    flex-direction: column;
    border-right: 1px solid var(--page-border);
    padding: 2.1rem 0.75rem 1rem;
  }

  .instagram-wordmark {
    padding: 0 0.75rem 1.7rem;
    font-family: "Brush Script MT", cursive;
    font-size: 1.7rem;
  }

  .compact-logo {
    display: none;
  }

  .instagram-left nav {
    display: grid;
    gap: 0.2rem;
  }

  .instagram-left :global(.nav-item) {
    justify-content: center;
    padding-inline: 0;
    min-height: 3.3rem;
    border-radius: 0.5rem;
    font-size: 0.9rem;
  }

  .instagram-left > :global(.nav-item) {
    margin-top: auto;
  }

  .instagram-feed {
    display: grid;
    min-width: 0;
    align-content: start;
    justify-items: center;
    gap: 1.25rem;
    padding: 1.25rem 0 3rem;
  }

  .instagram-feed.immersive {
    min-height: 100dvh;
    align-content: center;
    background: #000;
    padding: 1.5rem;
  }

  .story-strip {
    display: flex;
    width: 100%;
    gap: 1rem;
    overflow: hidden;
    border-bottom: 1px solid var(--page-border);
    padding: 0.75rem;
  }

  .story-strip > div {
    display: grid;
    flex: 0 0 3.9rem;
    justify-items: center;
    gap: 0.35rem;
  }

  .story-strip i {
    width: 3.5rem;
    height: 3.5rem;
    border-radius: 50%;
    padding: 3px;
    background: linear-gradient(
      125deg,
      #ffd600 15%,
      #ff7a00 30%,
      #ff0169,
      #d300c5 70%,
      #7638fa 85%
    );
  }

  .story-strip i::after {
    content: "";
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    background: light-dark(#efefef, #262626);
    box-shadow: 0 0 0 1px var(--page-bg);
  }

  .story-strip span {
    width: 100%;
    overflow: hidden;
    font-size: 0.65rem;
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .instagram-right {
    padding-top: 3rem;
  }

  .instagram-right .account-row {
    padding: 0.75rem 1rem;
  }

  .instagram-right .account-row strong {
    font-size: 0.78rem;
  }

  .instagram-right .account-row small {
    color: var(--page-muted);
    font-size: 0.72rem;
  }

  .instagram-right .account-row > b {
    margin-left: auto;
    color: var(--openpost-preview-accent-instagram);
    font-size: 0.68rem;
  }

  .instagram-right h2 {
    margin: 1rem;
    color: var(--page-muted);
    font-size: 0.82rem;
  }

  .suggested-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-right: 1rem;
  }

  .suggested-heading b {
    font-size: 0.68rem;
  }

  :global([data-preview-shell="instagram"]) :global(.follow-row > b) {
    background: transparent;
    color: var(--openpost-preview-accent-instagram);
    padding: 0;
  }

  @container social-page (max-width: 68rem) {
    .instagram-page {
      grid-template-columns: 5rem minmax(30rem, 39.5rem) minmax(15rem, 18rem);
    }

    .instagram-left {
      align-items: center;
      padding-inline: 0.35rem;
    }

    .instagram-wordmark {
      display: none;
    }

    .compact-logo {
      display: grid;
      margin-bottom: 1rem;
    }

    .instagram-left :global(.nav-item) {
      width: 3.2rem;
      justify-content: center;
      padding: 0;
    }

    .instagram-left :global(.nav-item strong) {
      display: none;
    }
  }

  @container social-page (max-width: 52rem) {
    .instagram-right {
      display: none;
    }

    .instagram-page {
      grid-template-columns: 4.25rem minmax(0, 39.5rem);
    }
  }

  @container social-page (max-width: 40rem) {
    .instagram-page {
      display: flex;
      flex-direction: column;
      min-height: 100dvh;
    }

    .instagram-left {
      display: none;
    }

    .instagram-feed,
    .instagram-feed.immersive {
      min-height: 100dvh;
      padding: 0 0 3.75rem;
    }

    .instagram-feed.immersive {
      padding-bottom: 0;
    }

    .instagram-mobile-header {
      display: flex;
      width: 100%;
      min-height: 3.5rem;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--page-border);
      padding: 0 0.9rem;
    }

    .instagram-mobile-header :global(svg) {
      width: 1.35rem;
      height: 1.35rem;
    }

    .instagram-feed.immersive .instagram-mobile-header,
    .instagram-feed.immersive ~ :global(.mobile-native-nav) {
      display: none;
    }

    .story-strip {
      padding-top: 1rem;
    }
  }

  :global(.preview-page[data-preview-shell="instagram"]) {
    --page-bg: light-dark(#fff, #0c1014);
    --page-surface: light-dark(#fff, #0c1014);
    --page-fg: light-dark(#262626, #f5f5f5);
    --page-muted: light-dark(#737373, #a8a8a8);
    --page-border: light-dark(#dbdbdb, #262626);
    font-family:
      "Optimistic Text", Optimistic, Montserrat, Helvetica, Arial, "Noto Sans", sans-serif;
    --page-soft: light-dark(#fafafa, #121212);
  }

  @container social-page (max-width: 40rem) {
    .instagram-mobile-header {
      gap: 20px;
    }

    .instagram-mobile-header :global(.native-search) {
      flex: 1;
      width: auto;
      min-height: 32px;
      border-radius: 8px;
    }

    .instagram-page :global(.instagram-bottom) {
      grid-template-columns: repeat(5, minmax(0, 1fr));
      justify-items: center;
    }
  }
</style>
