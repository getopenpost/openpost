<script lang="ts">
  import "../brand-accents.css";
  import Search from "@lucide/svelte/icons/search";
  import Plus from "@lucide/svelte/icons/plus";
  import SocialPreview from "../SocialPreview.svelte";
  import { brand, search } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
</script>

<div class="native-page peertube">
  <header class="topbar peertube-topbar">
    {@render brand(model.platform)}{@render search("Search videos")}
    <span class="publish" aria-hidden="true"><Plus />Publish</span>
  </header>
  <div class="watch-layout">
    <section class="video-main"><SocialPreview {model} {scheme} /></section>
    <aside class="other-videos" aria-hidden="true">
      <h2>Other videos</h2>
      {#each Array(4) as _, index (index)}
        <div class="video-miniature">
          <div class="miniature-thumb"><i></i></div>
          <div class="miniature-info">
            <b></b><span></span>
          </div>
        </div>
      {/each}
    </aside>
  </div>
</div>

<style>
  .native-page h2 {
    margin: 0;
  }

  .peertube :global(.brand) {
    color: var(--openpost-preview-accent-peertube);
  }

  .publish {
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--openpost-preview-accent-peertube-badge);
    color: #fff;
    border-radius: 4px;
    padding: 8px 16px;
    font-weight: 600;
  }

  .watch-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 40px;
    max-width: 1400px;
    margin: auto;
    padding: 32px 28px;
  }

  .video-main {
    min-width: 0;
  }

  .video-main :global(.social-preview) {
    max-width: 1100px;
    margin-inline: auto;
  }

  .other-videos h2 {
    margin-bottom: 18px;
    font-size: 16px;
  }

  .video-miniature {
    display: grid;
    gap: 12px;
    margin-bottom: 24px;
  }

  .miniature-thumb i {
    display: block;
    aspect-ratio: 16 / 9;
    border-radius: 4px;
    background: var(--native-soft);
  }

  .miniature-info b,
  .miniature-info span {
    display: block;
    border-radius: 999px;
    background: var(--native-soft);
  }

  .miniature-info b {
    width: 92%;
    height: 11px;
    margin-bottom: 8px;
  }

  .miniature-info span {
    width: 55%;
    height: 9px;
  }

  @container social-page (min-width: 68rem) {
    .watch-layout {
      grid-template-columns: minmax(0, 1fr) 340px;
    }
  }

  @container social-page (max-width: 52rem) {
    .watch-layout {
      gap: 24px;
      padding: 24px 16px;
    }
  }

  @container social-page (max-width: 40rem) {

    .peertube :global(.brand) {
      font-size: 19px;
    }

    .peertube :global(.brand svg) {
      width: 27px;
      height: 27px;
    }

    .peertube :global(.search),
    .publish {
      display: none;
    }

    .watch-layout {
      padding: 12px 0;
    }
  }
</style>
