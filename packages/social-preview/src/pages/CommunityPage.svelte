<script lang="ts">
  import "../brand-accents.css";
  import Home from "@lucide/svelte/icons/house";
  import Search from "@lucide/svelte/icons/search";
  import Plus from "@lucide/svelte/icons/plus";
  import User from "@lucide/svelte/icons/user-round";
  import Bell from "@lucide/svelte/icons/bell";
  import Compass from "@lucide/svelte/icons/compass";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import { platformNames } from "../model";
  import SocialPreview from "../SocialPreview.svelte";
  import { brand, search, bottom } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
  const platform = $derived(model.platform);
  const name = $derived(platformNames[model.platform]);
</script>

<div
  class="native-page"
  class:reddit={platform === "reddit"}
  class:lemmy={platform === "lemmy"}
  class:piefed={platform === "piefed"}
>
  <header class="topbar forum-topbar">
    {@render brand(model.platform)}{#if platform === "reddit"}{@render search(
        "Search Reddit",
      )}{:else}<div class="forum-links" aria-hidden="true">
        <strong>Communities</strong><span>Posts</span>
      </div>
      {@render search("Search")}{/if}
    <div class="top-icons" aria-hidden="true"><Plus /><Bell /><User /></div>
  </header>
  <div class="forum-layout">
    {#if platform === "reddit"}
      <aside class="forum-nav" aria-hidden="true">
        <div class="side-row"><Home /><strong>Home</strong></div>
        <div class="side-row"><Compass /><strong>Popular</strong></div>
        <hr />
        <small>EXPLORE</small>
        <div class="side-row"><Compass /><strong>All</strong></div>
        <div class="side-row">
          <Plus /><strong>Create a community</strong>
        </div>
      </aside>
    {/if}
    <section class="forum-feed">
      <div class="tabs" aria-hidden="true">
        <strong>{platform === "reddit" ? "Best" : "Subscribed"}</strong><span
          >{platform === "reddit" ? "Hot" : "Local"}</span
        ><span>{platform === "reddit" ? "New" : "All"}</span><ChevronDown />
      </div>
      {#if platform !== "reddit"}<div class="sort" aria-hidden="true">
          <strong>{platform === "piefed" ? "Hot" : "Active"}</strong><span>New</span><span>Top</span
          ><ChevronDown />
        </div>{/if}
      <SocialPreview {model} {scheme} />
      {#each Array(3) as _, index (index)}
        <div class="forum-ghost" aria-hidden="true">
          <i></i>
          <span><b></b><b></b><b></b></span>
        </div>
      {/each}
    </section>
    <aside class="community-sidebar" aria-hidden="true">
      <h2>{model.subtitle || "Community"}</h2>
      <p>
        {platform === "reddit" ? "Community information" : `A community on ${name}`}
      </p>
      <div class="community-action">
        {platform === "reddit" ? "Create Post" : "Create post"}
      </div>
      <hr />
      <h3>About this community</h3>
      <footer>
        {platform === "reddit"
          ? "Reddit Rules · Privacy Policy · User Agreement"
          : "Communities · About · Instances"}
      </footer>
    </aside>
  </div>
  {#if platform === "reddit"}{@render bottom()}{/if}
</div>

<style>
  .native-page h2,
  .native-page h3,
  .native-page p {
    margin: 0;
  }

  .forum-feed :global(.social-preview) {
    width: 100%;
  }

  .reddit {
    --native-bg: light-dark(#fff, #0e1113);
    --native-panel: light-dark(#f6f7f8, #181c1f);
    --native-text: light-dark(#0f1a1c, #eef1f3);
    --native-border: light-dark(#e2e7e9, #303537);
    --native-soft: light-dark(#e5ebee, #2a3236);
  }

  .reddit :global(.brand) {
    color: light-dark(#d93900, #ff6a33);
  }

  .reddit .forum-layout {
    grid-template-columns: 220px minmax(0, 740px) 300px;
    gap: 24px;
    max-width: 1360px;
  }

  .forum-topbar {
    min-height: 58px;
  }

  .forum-links {
    display: flex;
    gap: 24px;
  }

  .forum-layout {
    display: grid;
    grid-template-columns: minmax(0, 800px) 300px;
    gap: 32px;
    max-width: 1160px;
    margin: auto;
    padding: 24px 20px;
  }

  .forum-nav {
    border-right: 1px solid var(--native-border);
    padding-right: 20px;
  }

  .forum-nav small {
    color: var(--native-muted);
  }

  .forum-feed {
    min-width: 0;
  }

  .sort {
    display: flex;
    gap: 20px;
    align-items: center;
    padding: 16px 20px;
    color: var(--native-muted);
  }

  .sort :global(svg) {
    width: 16px;
  }

  .forum-ghost {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 14px 16px;
    border-bottom: 1px solid var(--native-border);
  }

  .forum-ghost i {
    width: 36px;
    height: 36px;
    flex: none;
    border-radius: 50%;
    background: light-dark(rgb(0 0 0 / 10%), rgb(255 255 255 / 16%));
  }

  .forum-ghost span {
    display: grid;
    flex: 1;
    gap: 8px;
    padding-top: 2px;
  }

  .forum-ghost b {
    display: block;
    border-radius: 999px;
    background: light-dark(rgb(0 0 0 / 10%), rgb(255 255 255 / 16%));
  }

  .forum-ghost b:first-child {
    width: 42%;
    height: 11px;
  }

  .forum-ghost b:nth-child(2) {
    width: 88%;
    height: 9px;
  }

  .forum-ghost b:last-child {
    width: 64%;
    height: 9px;
  }

  .community-sidebar {
    align-self: start;
    background: var(--native-panel);
    border: 1px solid var(--native-border);
    border-radius: 8px;
    padding: 20px;
  }

  .community-sidebar p {
    margin-top: 8px;
    color: var(--native-muted);
  }

  .community-action {
    padding: 8px;
    text-align: center;
    border: 1px solid var(--native-border);
    border-radius: 20px;
    margin-top: 20px;
  }

  .lemmy {
    --native-bg: light-dark(#fff, #222);
    --native-panel: light-dark(#f8f9fa, #303030);
  }

  .lemmy .topbar {
    background: light-dark(#f8f9fa, #303030);
  }

  .piefed .topbar {
    border-top: 4px solid var(--openpost-preview-accent-piefed);
  }

  @container social-page (max-width: 68rem) {
    .reddit .forum-layout {
      grid-template-columns: minmax(0, 740px) 280px;
    }

    .forum-nav {
      display: none;
    }
  }

  @container social-page (max-width: 52rem) {
    .forum-layout,
    .reddit .forum-layout {
      grid-template-columns: minmax(0, 1fr);
    }

    .community-sidebar {
      display: none;
    }
  }

  @container social-page (max-width: 40rem) {
    :is(.reddit, .lemmy, .piefed) :global(.bottom) {
      display: flex;
      align-items: center;
      justify-content: space-around;
      min-height: 56px;
      position: sticky;
      bottom: 0;
      background: var(--native-panel);
      border-top: 1px solid var(--native-border);
    }

    :is(.reddit, .lemmy, .piefed) :global(.brand) {
      font-size: 19px;
    }

    :is(.reddit, .lemmy, .piefed) :global(.brand svg) {
      width: 27px;
      height: 27px;
    }

    .forum-links {
      display: none;
    }

    .forum-layout,
    .reddit .forum-layout {
      padding: 0;
      margin: 0;
      width: 100%;
    }

    .forum-topbar :global(.brand strong) {
      display: none;
    }

    .forum-topbar .top-icons > :global(svg):first-child {
      display: none;
    }

    .forum-topbar :global(.search) {
      min-height: 36px;
      padding: 0 12px;
    }

    .forum-topbar .top-icons {
      gap: 12px;
    }
  }

  @container social-page (max-width: 40rem) {
    .reddit {
      display: flex;
      flex-direction: column;
    }

    :is(.reddit, .lemmy, .piefed) :global(.bottom) {
      margin-top: auto;
    }
  }
</style>
