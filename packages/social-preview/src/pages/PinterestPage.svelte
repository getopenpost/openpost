<script lang="ts">
  import Home from "@lucide/svelte/icons/house";
  import Search from "@lucide/svelte/icons/search";
  import User from "@lucide/svelte/icons/user-round";
  import Bell from "@lucide/svelte/icons/bell";
  import MessageCircle from "@lucide/svelte/icons/message-circle";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import SocialPreview from "../SocialPreview.svelte";
  import { brand, search, bottom } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
</script>

<div class="native-page pinterest">
  <header class="topbar pinterest-topbar">
    {@render brand(model.platform)}<strong aria-hidden="true">Home</strong><span
      class="desktop"
      aria-hidden="true">Create</span
    >{@render search("Search")}
    <div class="top-icons" aria-hidden="true">
      <Bell /><MessageCircle /><User /><ChevronDown />
    </div>
  </header>
  <div class="pin-closeup">
    <section class="pin-detail"><SocialPreview {model} {scheme} /></section>
    <aside class="related-pins" aria-hidden="true">
      <h2>More like this</h2>
      <div class="related-grid">
        {#each [{ ratio: "3/4", wide: "70%" }, { ratio: "4/5", wide: "85%" }, { ratio: "1/1", wide: "60%" }, { ratio: "2/3", wide: "75%" }, { ratio: "4/3", wide: "55%" }, { ratio: "3/4", wide: "80%" }] as tile, index (index)}
          <div class="related-pin">
            <i style={`aspect-ratio: ${tile.ratio};`}></i>
            <span style={`width: ${tile.wide};`}></span>
            <b></b>
          </div>
        {/each}
      </div>
    </aside>
  </div>
  {@render bottom()}
</div>

<style>
  .native-page h2 {
    margin: 0;
  }

  .pinterest :global(.brand) {
    color: light-dark(#bd081b, #ff8a99);
  }

  .pinterest-topbar {
    gap: 28px;
    border: 0;
    min-height: 88px;
  }

  .pinterest-topbar :global(.search) {
    max-width: none;
    min-height: 48px;
  }

  /* The shared narrow topbar spacing still wins over Pinterest's desktop header. */
  @container social-page (max-width: 52rem) {
    .pinterest-topbar {
      gap: 16px;
    }
  }

  @container social-page (max-width: 40rem) {
    .pinterest-topbar {
      min-height: 58px;
      gap: 12px;
    }
  }

  .pin-closeup {
    display: grid;
    gap: 24px;
    max-width: 1080px;
    margin: 32px auto;
    padding: 0 24px;
  }

  .pin-closeup .pin-detail {
    max-width: none;
    margin: 0;
    padding: 0;
  }

  .related-pins h2 {
    margin-bottom: 14px;
    font-size: 16px;
  }

  .related-grid {
    columns: 2;
    column-gap: 16px;
  }

  .related-pin {
    display: grid;
    gap: 10px;
    margin-bottom: 16px;
    padding: 12px;
    border-radius: 20px;
    background: var(--native-panel);
    break-inside: avoid;
  }

  .related-pin i {
    display: block;
    border-radius: 14px;
    background: var(--native-soft);
  }

  .related-pin span,
  .related-pin b {
    display: block;
    height: 10px;
    border-radius: 999px;
    background: var(--native-soft);
  }

  .related-pin b {
    width: 40%;
  }

  @container social-page (min-width: 68rem) {
    .pin-closeup {
      grid-template-columns: minmax(0, 48rem) minmax(0, 1fr);
      align-items: start;
    }
  }

  @container social-page (max-width: 68rem) {
    .pinterest :global(.brand strong) {
      display: none;
    }
  }

  @container social-page (max-width: 40rem) {
    .pinterest :global(.bottom) {
      display: flex;
      align-items: center;
      justify-content: space-around;
      min-height: 56px;
      position: sticky;
      bottom: 0;
      background: var(--native-panel);
      border-top: 1px solid var(--native-border);
    }

    .pinterest :global(.brand) {
      font-size: 19px;
    }

    .pinterest :global(.brand svg) {
      width: 27px;
      height: 27px;
    }

    .desktop {
      display: none;
    }

    .pin-closeup {
      margin: 0;
      padding: 0 12px;
    }

    .pinterest-topbar > strong,
    .pinterest-topbar .top-icons {
      display: none;
    }

    .pinterest-topbar :global(.search) {
      min-height: 40px;
    }
  }

  @container social-page (max-width: 40rem) {
    .pinterest {
      display: flex;
      flex-direction: column;
    }

    .pinterest :global(.bottom) {
      margin-top: auto;
    }
  }
</style>
