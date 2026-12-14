<script lang="ts">
  import { previewLabels } from "../labels";
  import Home from "@lucide/svelte/icons/house";
  import Search from "@lucide/svelte/icons/search";
  import Plus from "@lucide/svelte/icons/plus";
  import User from "@lucide/svelte/icons/user-round";
  import Bell from "@lucide/svelte/icons/bell";
  import Compass from "@lucide/svelte/icons/compass";
  import Bookmark from "@lucide/svelte/icons/bookmark";
  import SocialPreview from "../SocialPreview.svelte";
  import { brand, search, bottom, profile } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";
  const t = previewLabels();

  let { model, scheme }: PageShellProps = $props();
</script>

<div class="native-page pixelfed">
  <header class="topbar">
    {@render brand(model.platform)}{@render search(t().search)}
    <div class="top-icons" aria-hidden="true">
      <Home /><Compass /><Plus /><Bell /><User />
    </div>
  </header>
  <div class="photo-layout">
    <section class="photo-feed">
      <div class="tabs" aria-hidden="true">
        <strong>Home</strong><span>Local</span><span>Discover</span>
      </div>
      <SocialPreview {model} {scheme} />
    </section>
    <aside class="photo-sidebar" aria-hidden="true">
      {@render profile(model.identity, 44)}
      <h2>Discover</h2>
      <p>Explore photos from the community</p>
      <div class="side-row"><Compass /><strong>Explore</strong></div>
      <div class="side-row"><Bookmark /><strong>Collections</strong></div>
      <footer>About · Help · Privacy · Terms</footer>
    </aside>
  </div>
  {@render bottom()}
</div>

<style>
  .native-page h2,
  .native-page p {
    margin: 0;
  }

  .pixelfed {
    --native-bg: light-dark(#fafafa, #121212);
  }

  .pixelfed .topbar {
    justify-content: center;
    gap: 64px;
  }

  .pixelfed :global(.search) {
    max-width: 260px;
    min-height: 34px;
    border-radius: 6px;
  }

  .pixelfed .top-icons {
    margin: 0;
  }

  .photo-layout {
    display: grid;
    grid-template-columns: minmax(0, 600px) 280px;
    justify-content: center;
    gap: 40px;
    padding: 28px 20px;
  }

  .photo-feed {
    min-width: 0;
  }

  .photo-feed .tabs {
    margin-bottom: 18px;
    background: var(--native-panel);
    border: 1px solid var(--native-border);
    border-radius: 4px;
  }

  .photo-sidebar {
    padding-top: 12px;
  }

  .photo-sidebar p {
    color: var(--native-muted);
    margin: 10px 0;
  }

  @container social-page (max-width: 68rem) {
    .photo-layout {
      grid-template-columns: minmax(0, 600px);
    }

    .photo-sidebar {
      display: none;
    }
  }

  @container social-page (max-width: 52rem) {
    .pixelfed .topbar {
      gap: 24px;
    }

    .pixelfed :global(.search) {
      display: none;
    }
  }

  @container social-page (max-width: 40rem) {
    .photo-layout {
      display: block;
      padding: 0;
    }

    .photo-feed .tabs {
      border-radius: 0;
      border-inline: 0;
      margin: 0;
    }

    .pixelfed .top-icons > :global(svg):nth-child(-n + 3) {
      display: none;
    }

    .pixelfed {
      display: flex;
      flex-direction: column;
    }
  }
</style>
