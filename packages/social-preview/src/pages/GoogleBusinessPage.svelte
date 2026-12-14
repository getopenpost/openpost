<script lang="ts">
  import { previewLabels } from "../labels";
  import "../brand-accents.css";
  import MapPin from "@lucide/svelte/icons/map-pin";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import { search } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";
  const t = previewLabels();

  let { model, scheme }: PageShellProps = $props();
</script>

<div class="native-page googlebusiness">
  <header class="topbar google-topbar">
    <strong class="google-wordmark" aria-hidden="true">Google</strong>{@render search(
      (model.identity.displayName || t().yourName),
    )}<PreviewAvatar identity={model.identity} size={32} />
  </header>
  <div class="google-tabs" aria-hidden="true">
    <strong>All</strong><span>Maps</span><span>Images</span><span>Videos</span><span>More</span>
  </div>
  <section class="business-layout">
    <header>
      <h2>{model.identity.displayName || t().yourName}</h2>
      <span class="business-label"><MapPin />Business profile</span>
    </header>
    <div class="tabs" aria-hidden="true">
      <strong>Overview</strong><span>Updates</span><span>Photos</span>
    </div>
    <h3>Updates</h3>
    <SocialPreview {model} {scheme} />
  </section>
</div>

<style>
  .native-page h2,
  .native-page h3 {
    margin: 0;
  }

  .googlebusiness {
    --native-bg: light-dark(#fff, #202124);
    --native-panel: light-dark(#fff, #303134);
    --native-text: light-dark(#202124, #e8eaed);
    --native-muted: light-dark(#5f6368, #9aa0a6);
    --native-border: light-dark(#dadce0, #5f6368);
    font-family: "Google Sans Text", Roboto, Arial, sans-serif;
  }

  .google-wordmark {
    font-size: 28px;
    color: light-dark(
      var(--openpost-preview-accent-googlebusiness),
      var(--openpost-preview-accent-googlebusiness-dark)
    );
    font-weight: 500;
    letter-spacing: -1px;
  }

  .google-topbar {
    padding-top: 28px;
    padding-bottom: 20px;
    border: 0;
  }

  .google-topbar :global(.search) {
    border: 1px solid var(--native-border);
    background: var(--native-panel);
  }

  /* The shared narrow topbar padding still wins over Google's desktop header. */
  @container social-page (max-width: 40rem) {
    .google-topbar {
      padding-block: 10px;
    }
  }

  .google-tabs {
    display: flex;
    gap: 30px;
    padding: 12px 28px 16px 150px;
    border-bottom: 1px solid var(--native-border);
    color: var(--native-muted);
  }

  .business-layout {
    max-width: 720px;
    margin: 32px 0 0 150px;
    padding: 0 24px 40px 0;
  }

  .business-layout h2 {
    font-size: 28px;
    font-weight: 400;
    overflow-wrap: anywhere;
  }

  .business-label {
    display: flex;
    gap: 6px;
    align-items: center;
    color: var(--native-muted);
    margin: 10px 0 20px;
  }

  .business-label :global(svg) {
    width: 16px;
    height: 16px;
  }

  .business-layout h3 {
    margin: 24px 0 16px;
    font-size: 20px;
    font-weight: 500;
  }

  @container social-page (max-width: 52rem) {

    .business-layout {
      margin-left: 28px;
    }

    .google-tabs {
      padding-left: 28px;
    }
  }

  @container social-page (max-width: 40rem) {

    .google-topbar {
      flex-wrap: wrap;
    }

    .google-topbar :global(.search) {
      order: 3;
      flex-basis: 100%;
    }

    .google-topbar > :global(.preview-avatar) {
      margin-left: auto;
    }

    .google-tabs {
      gap: 22px;
      padding: 10px 12px;
    }

    .business-layout {
      margin: 20px 0 0;
      padding: 0 12px 24px;
    }

    .business-layout h2 {
      font-size: 24px;
    }
  }
</style>
