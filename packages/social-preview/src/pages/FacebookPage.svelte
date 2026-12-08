<script lang="ts">
  import "../brand-accents.css";
  import Home from "@lucide/svelte/icons/house";
  import ImageIcon from "@lucide/svelte/icons/image";
  import MoreHorizontal from "@lucide/svelte/icons/ellipsis";
  import Search from "@lucide/svelte/icons/search";
  import Smile from "@lucide/svelte/icons/smile";
  import Video from "@lucide/svelte/icons/video";
  import PlatformGlyph from "../PlatformGlyph.svelte";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import VerifiedBadge from "../VerifiedBadge.svelte";
  import { navIcon, navItem, nativeContextPost, mobileNav, searchBox } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
</script>

{#snippet contactRow(name: string, tone: string)}
  <div class="contact-row" aria-hidden="true">
    <i style={`--avatar-tone: ${tone}`}>{name.slice(0, 1)}<b></b></i>
    <strong>{name}</strong>
  </div>
{/snippet}

<header class="facebook-topbar">
  <div class="facebook-brand">
    <PlatformGlyph platform="facebook" label="Facebook" />
  </div>
  {@render searchBox("Search Facebook")}
  <nav aria-hidden="true" aria-label="Facebook navigation">
    {@render navItem("home", "Home", true)}
    {@render navItem("video", "Video")}
    {@render navItem("users", "Groups")}
  </nav>
  <div class="top-actions">
    {@render navIcon("menu")}{@render navIcon("message")}{@render navIcon("bell")}<PreviewAvatar
      identity={model.identity}
      size={38}
    />
  </div>
</header>
<div class="facebook-page">
  <aside class="facebook-left">
    <div class="account-row">
      <PreviewAvatar identity={model.identity} size={36} /><span class="identity-name"
        ><strong>{model.identity.displayName}</strong>{#if model.identity.verified}<VerifiedBadge
            platform={model.platform}
          />{/if}</span
      >
    </div>
    {@render navItem("users", "Friends")}
    {@render navItem("video", "Video")}
    {@render navItem("bookmark", "Saved")}
    {@render navItem("users", "Groups")}
    {@render navItem("compass", "Feeds")}
  </aside>
  <section class="facebook-feed">
    <div class="facebook-stories" aria-hidden="true">
      {#each ["Create story", "Maya", "Ari", "OpenPost Image Editor"] as story, index (story)}
        <div
          style={`--story-tone: ${["var(--openpost-preview-accent-facebook)", "#7c3aed", "#db2777", "#0f766e"][index]}`}
        >
          <i>{story.slice(0, 1)}</i><span>{story}</span>
        </div>
      {/each}
    </div>
    <div class="facebook-composer">
      <PreviewAvatar identity={model.identity} size={40} />
      <span>What’s on your mind?</span>
      <footer>
        <b><Video /> Live video</b><b><ImageIcon /> Photo/video</b><b><Smile /> Feeling/activity</b>
      </footer>
    </div>
    <SocialPreview {model} {scheme} />
    {@render nativeContextPost(
      "OpenPost Community",
      "This week’s community round-up is ready. Thanks to everyone who shared feedback.",
      "var(--openpost-preview-accent-facebook)",
    )}
  </section>
  <aside class="facebook-right">
    <div class="contacts-heading">
      <h2>Contacts</h2>
      <Video /><Search /><MoreHorizontal />
    </div>
    {@render contactRow("Maya Chen", "#7c3aed")}
    {@render contactRow("Ari Santos", "#db2777")}
    {@render contactRow("OpenPost Image Editor Notes", "#2563eb")}
    {@render contactRow("Open Design", "#0f766e")}
  </aside>
  {@render mobileNav(model)}
</div>

<style>
  .facebook-page {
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

  .account-row > .identity-name {
    display: flex;
  }

  .account-row strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .contact-row > i {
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

  .facebook-topbar {
    position: sticky;
    z-index: 20;
    top: 0;
    display: flex;
    align-items: center;
    background: var(--page-surface);
  }

  .facebook-composer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.65rem;
    border: 1px solid var(--page-border);
    border-radius: 0.5rem;
    background: var(--page-surface);
    padding: 0.75rem 1rem;
  }

  .facebook-composer span {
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

  .facebook-composer footer {
    display: flex;
    width: 100%;
    justify-content: space-around;
    border-top: 1px solid var(--page-border);
    padding-top: 0.6rem;
  }

  .facebook-composer footer b {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--page-muted);
    font-size: 0.68rem;
  }

  .facebook-composer footer :global(svg) {
    width: 1.15rem;
    height: 1.15rem;
  }

  .facebook-topbar {
    height: 3.5rem;
    min-height: 3.5rem;
    border-bottom: 1px solid var(--page-border);
    box-shadow: 0 1px 2px rgb(0 0 0 / 10%);
    padding: 0 1rem;
  }

  .facebook-brand {
    display: grid;
    width: 2.5rem;
    height: 2.5rem;
    place-items: center;
    color: var(--openpost-preview-accent-facebook);
  }

  .facebook-brand :global(svg) {
    width: 2.5rem;
    height: 2.5rem;
  }

  .facebook-topbar :global(.native-search) {
    width: 15rem;
    margin-left: 0.4rem;
    min-height: 2.5rem;
  }

  .facebook-topbar nav {
    display: flex;
    margin-inline: auto;
  }

  .facebook-topbar :global(.nav-item) {
    width: 7rem;
    justify-content: center;
    border-radius: 0.5rem;
  }

  .facebook-topbar :global(.nav-item strong) {
    font-size: 0.9rem;
  }

  .facebook-topbar :global(.nav-item.active) {
    border-bottom: 3px solid var(--openpost-preview-accent-facebook);
    border-radius: 0;
    color: var(--openpost-preview-accent-facebook);
  }

  .facebook-topbar .top-actions > :global(svg) {
    width: 2.5rem;
    height: 2.5rem;
    flex: none;
  }

  .facebook-page {
    display: grid;
    grid-template-columns: minmax(14rem, 18rem) minmax(0, 42rem) minmax(14rem, 18rem);
    justify-content: space-between;
    gap: 2rem;
    padding: 1.25rem 1rem;
  }

  .facebook-left,
  .facebook-right {
    position: sticky;
    top: 4.5rem;
    height: max-content;
  }

  .facebook-left {
    display: grid;
    gap: 0.15rem;
  }

  .facebook-left .account-row {
    min-height: 3rem;
    padding-inline: 0.75rem;
  }

  .facebook-left .account-row strong {
    font-size: 0.82rem;
  }

  .facebook-left :global(.nav-item) {
    min-height: 3rem;
    border-radius: 0.5rem;
    font-size: 0.82rem;
  }

  .facebook-feed {
    display: grid;
    min-width: 0;
    align-content: start;
    justify-items: center;
    gap: 1rem;
  }

  .facebook-stories {
    display: grid;
    width: min(100%, 41.25rem);
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.5rem;
  }

  .facebook-stories > div {
    position: relative;
    min-height: 10rem;
    overflow: hidden;
    border-radius: 0.7rem;
    background: color-mix(
      in srgb,
      var(--story-tone, var(--openpost-preview-accent-facebook)) 22%,
      var(--page-surface)
    );
    box-shadow: 0 1px 2px rgb(0 0 0 / 16%);
  }

  .facebook-stories i {
    display: grid;
    width: 2.25rem;
    height: 2.25rem;
    margin: 0.65rem;
    place-items: center;
    border: 3px solid var(--openpost-preview-accent-facebook);
    border-radius: 50%;
    background: var(--story-tone);
    color: #fff;
    font-size: 0.72rem;
    font-style: normal;
    font-weight: 700;
  }

  .facebook-stories span {
    position: absolute;
    right: 0.55rem;
    bottom: 0.55rem;
    left: 0.55rem;
    color: var(--page-fg);
    font-size: 0.68rem;
    font-weight: 700;
  }

  .facebook-composer {
    width: min(100%, 41.25rem);
  }

  .facebook-composer footer b:first-child :global(svg) {
    color: #f3425f;
  }

  .facebook-composer footer b:nth-child(2) :global(svg) {
    color: #45bd62;
  }

  .facebook-composer footer b:last-child :global(svg) {
    color: #f7b928;
  }

  :global([data-preview-shell="facebook"]) :global(.context-post) {
    width: min(100%, 41.25rem);
    border-radius: 0.65rem;
    background: var(--page-surface);
    box-shadow: 0 1px 2px rgb(0 0 0 / 10%);
  }

  .facebook-right h2 {
    margin: 0 1rem;
    color: var(--page-muted);
    font-size: 0.92rem;
  }

  .contacts-heading {
    display: flex;
    align-items: center;
    color: var(--page-muted);
    padding: 0 0.75rem;
  }

  .contacts-heading h2 {
    margin: 0 auto 0 0;
  }

  .contacts-heading :global(svg) {
    width: 1rem;
    height: 1rem;
    margin-left: 0.85rem;
  }

  .contact-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.65rem 0.75rem;
  }

  .contact-row > i {
    position: relative;
  }

  .contact-row > i > b {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 0.65rem;
    height: 0.65rem;
    border: 2px solid var(--page-bg);
    border-radius: 50%;
    background: #31a24c;
  }

  .contact-row > strong {
    min-width: 0;
    font-size: 0.8rem;
    overflow-wrap: anywhere;
  }

  @container social-page (max-width: 68rem) {
    .facebook-page {
      grid-template-columns: 5rem minmax(0, 42rem) 15rem;
      gap: 1rem;
    }

    .facebook-left :global(.nav-item strong),
    .facebook-left .account-row strong {
      display: none;
    }

    .facebook-left :global(.nav-item) {
      width: 3.2rem;
      padding: 0;
      justify-content: center;
    }

    .facebook-left .account-row {
      padding: 0;
      justify-content: center;
    }
  }

  @container social-page (max-width: 52rem) {
    .facebook-left,
    .facebook-right {
      display: none;
    }

    .facebook-page {
      display: block;
    }
  }

  @container social-page (max-width: 40rem) {
    .facebook-page {
      display: flex;
      flex-direction: column;
      min-height: 100dvh;
    }

    .facebook-composer {
      display: none;
    }

    .facebook-topbar nav {
      display: none;
    }

    .facebook-topbar {
      padding-inline: 0.75rem;
    }

    .facebook-topbar :global(.native-search) {
      display: flex;
      width: 2.5rem;
      min-width: 2.5rem;
      min-height: 2.5rem;
      padding: 0.65rem;
    }

    .facebook-topbar :global(.native-search span) {
      display: none;
    }

    .facebook-page {
      padding: 0;
    }

    .facebook-topbar .top-actions {
      margin-left: auto;
    }

    .facebook-feed {
      gap: 0;
      padding-bottom: 3.75rem;
    }

    .facebook-stories {
      gap: 0.35rem;
      padding: 0.65rem;
    }

    .facebook-stories > div {
      min-height: 8.5rem;
    }
  }

  :global(.preview-page[data-preview-shell="facebook"]) {
    --page-bg: light-dark(#f0f2f5, #18191a);
    --page-surface: light-dark(#fff, #242526);
    --page-fg: #050505;
    --page-muted: #65676b;
    --page-border: light-dark(#dddfe2, #3e4042);
    --page-soft: light-dark(#f0f2f5, #3a3b3c);
    font-family:
      system-ui,
      -apple-system,
      BlinkMacSystemFont,
      "Segoe UI Historic",
      "Segoe UI",
      Helvetica,
      Arial,
      sans-serif;
  }

  @container social-page (max-width: 40rem) {
    .facebook-feed {
      padding-bottom: 0;
      gap: 8px;
    }

    .facebook-feed :global(.facebook-preview) {
      border-radius: 0;
    }
  }
</style>
