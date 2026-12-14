<script lang="ts">
  import "./brand-accents.css";
  import PinterestPreview from "./PinterestPreview.svelte";
  import GoogleBusinessPreview from "./GoogleBusinessPreview.svelte";
  import DiscordPreview from "./DiscordPreview.svelte";
  import FacebookPreview from "./FacebookPreview.svelte";
  import InstagramPreview from "./InstagramPreview.svelte";
  import LinkedInPreview from "./LinkedInPreview.svelte";
  import CommunityPreview from "./CommunityPreview.svelte";
  import MicroPreview from "./MicroPreview.svelte";
  import { platformNames, type PreviewModel, type PreviewScheme } from "./model";
  import VerticalPreview from "./VerticalPreview.svelte";
  import TelegramPreview from "./TelegramPreview.svelte";
  import YouTubePreview from "./YouTubePreview.svelte";

  import PreviewMediaView from "./PreviewMedia.svelte";
  import { providePreviewEditing, type PreviewEditing } from "./editing";
  import {
    fillLabel,
    formatLabel,
    previewLabels,
    providePreviewLabels,
    type PreviewLabels,
  } from "./labels";

  interface Props {
    model: PreviewModel;
    editor?: PreviewEditing;
    class?: string;
    compact?: boolean;
    scheme?: PreviewScheme;
    /** Localized strings for everything the preview renders itself; English by default. */
    labels?: PreviewLabels;
  }

  let {
    model,
    editor,
    class: className = "",
    compact = false,
    scheme = "system",
    labels,
  }: Props = $props();
  providePreviewEditing(() => editor);
  providePreviewLabels(() => labels);
  const t = previewLabels();
  const platformName = $derived(platformNames[model.platform]);
  const previewLabel = $derived(
    fillLabel(t().previewOf, {
      platform: platformName,
      format: formatLabel(t(), model.format),
    }),
  );
</script>

<div
  class={[
    "social-preview",
    `platform-${model.platform}`,
    `format-${model.format}`,
    className,
  ]}
  data-preview-scheme={scheme}
  style:color-scheme={scheme === "system" ? undefined : scheme}
  data-platform={model.platform}
  data-format={model.format}
  aria-label={previewLabel}
>
  {#if model.platform === "unsupported"}
    {#if editor}
      <div class="fallback-editor">
        <p role="status">{t().unavailableBody}</p>
        {#each model.segments as segment, index (segment.id)}
          {@render editor.text(segment)}
          <PreviewMediaView media={segment.media ?? (index === 0 ? model.media : [])} {segment} />
        {/each}
      </div>
    {:else}
      <div class="unsupported-preview" role="status">
        <strong>{t().unavailableTitle}</strong>
        <p>{t().unavailableBody}</p>
      </div>
    {/if}
  {:else if model.platform === "pinterest"}
    <PinterestPreview {model} {compact} />
  {:else if model.platform === "googlebusiness"}
    <GoogleBusinessPreview {model} {compact} />
  {:else if model.platform === "reddit"}
    <CommunityPreview {model} platform="reddit" {compact} />
  {:else if model.platform === "x"}
    <MicroPreview {model} platform="x" {compact} />
  {:else if model.platform === "mastodon"}
    <MicroPreview {model} platform="mastodon" {compact} />
  {:else if model.platform === "pixelfed"}
    {#if model.format === "thread"}
      <div class="photo-thread">
        {#each model.segments as segment, index (segment.id)}
          <InstagramPreview
            platform="pixelfed"
            {compact}
            model={{
              ...model,
              format: "post",
              segments: [segment],
              media: index === 0 ? model.media : [],
              card: segment.card ?? (index === 0 ? model.card : undefined),
              poll: segment.poll ?? (index === 0 ? model.poll : undefined),
              contentWarning:
                segment.contentWarning ??
                (index === 0 ? model.contentWarning : undefined),
            }}
          />
        {/each}
      </div>
    {:else}<InstagramPreview {model} platform="pixelfed" {compact} />{/if}
  {:else if model.platform === "peertube"}
    <YouTubePreview {model} platform="peertube" {compact} />
  {:else if model.platform === "lemmy"}
    <CommunityPreview {model} platform="lemmy" {compact} />
  {:else if model.platform === "piefed"}
    <CommunityPreview {model} platform="piefed" {compact} />
  {:else if model.platform === "bluesky"}
    <MicroPreview {model} platform="bluesky" {compact} />
  {:else if model.platform === "devnull"}
    <MicroPreview {model} platform="devnull" {compact} />
  {:else if model.platform === "threads"}
    <MicroPreview {model} platform="threads" {compact} />
  {:else if model.platform === "linkedin"}
    <LinkedInPreview {model} {compact} />
  {:else if model.platform === "instagram"}
    <InstagramPreview {model} {compact} />
  {:else if model.platform === "facebook"}
    <FacebookPreview {model} {compact} />
  {:else if model.platform === "youtube"}
    <YouTubePreview {model} {compact} />
  {:else if model.platform === "tiktok"}
    <VerticalPreview {model} platform="tiktok" {compact} />
  {:else if model.platform === "discord"}
    <DiscordPreview {model} {compact} />
  {:else if model.platform === "telegram"}
    <TelegramPreview {model} {compact} />
  {/if}
</div>

<style>
  .social-preview {
    display: grid;
    min-width: 0;
    width: 100%;
    color-scheme: light dark;
    container-type: inline-size;
    place-items: center;
  }

  .social-preview[data-preview-scheme="light"] {
    color-scheme: light;
  }
  .social-preview[data-preview-scheme="dark"] {
    color-scheme: dark;
  }
  :global(.dark) .social-preview[data-preview-scheme="system"] {
    color-scheme: dark;
  }
  :global(.light) .social-preview[data-preview-scheme="system"] {
    color-scheme: light;
  }
  .social-preview :global(*) {
    box-sizing: border-box;
  }
  .social-preview :global(button:focus-visible) {
    outline: 2px solid light-dark(#0068b5, #8acbff);
    outline-offset: 3px;
  }

  /* Linked entities in post text, coloured as each network renders them. The
     inline editor's decorations and selected mention nodes share these styles.
     Light colours are darkened where the brand colour falls below 4.5:1 on its
     background. */
  .social-preview :global(:is(.rt-entity, [data-mention="true"])) {
    color: var(--native-link, light-dark(var(--openpost-preview-accent-x-link-light), var(--openpost-preview-accent-x)));
    overflow-wrap: anywhere;
    text-decoration: none;
  }
  .social-preview :global([data-mention="true"]) {
    border-radius: 0;
    background: transparent;
  }
  .social-preview :global(a.rt-entity:hover) {
    text-decoration: underline;
  }
  .social-preview :global(a.rt-entity:focus-visible) {
    outline: 2px solid currentColor;
    outline-offset: 1px;
    border-radius: 2px;
  }
  .social-preview[data-platform="x"] :global(:is(.rt-entity, [data-mention="true"])),
  .social-preview[data-platform="devnull"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(var(--openpost-preview-accent-x-link-light), var(--openpost-preview-accent-x));
  }
  .social-preview[data-platform="mastodon"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(#563acc, #8c8dff);
  }
  .social-preview[data-platform="pixelfed"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(var(--openpost-preview-accent-pixelfed-link-light), var(--openpost-preview-accent-pixelfed-link-dark));
  }
  .social-preview[data-platform="bluesky"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(#0171e9, #208bfe);
  }
  .social-preview[data-platform="linkedin"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(var(--openpost-preview-accent-linkedin), #71b7fb);
    font-weight: 600;
  }
  .social-preview[data-platform="threads"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(#0078c6, #4cb5f9);
  }
  .social-preview[data-platform="instagram"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(#00376b, #e0f1ff);
  }
  .social-preview[data-platform="facebook"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(#0064d1, #4599ff);
  }
  .social-preview[data-platform="youtube"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(#065fd4, #3ea6ff);
  }
  .social-preview[data-platform="tiktok"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: inherit;
    font-weight: 700;
  }
  .social-preview[data-platform="discord"] :global(:is(.rt-mention, [data-mention="true"])) {
    border-radius: 3px;
    background: light-dark(rgb(88 101 242 / 15%), rgb(88 101 242 / 30%));
    color: light-dark(#5865f2, #c9cdfb);
    padding: 0 2px;
    font-weight: 500;
  }
  .social-preview[data-platform="discord"] :global(:is(.rt-mention, [data-mention="true"]):hover) {
    background: light-dark(rgb(88 101 242 / 25%), rgb(88 101 242 / 45%));
    color: light-dark(#4752c4, #fff);
  }
  .social-preview[data-platform="telegram"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(var(--openpost-preview-accent-telegram-link-light), var(--openpost-preview-accent-telegram-dark));
  }
  .social-preview[data-platform="reddit"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(#0045ac, #648efc);
    text-decoration: underline;
  }
  .social-preview[data-platform="peertube"] :global(:is(.rt-entity, [data-mention="true"])) {
    color: light-dark(var(--openpost-preview-accent-peertube-link-light), var(--openpost-preview-accent-peertube-link-dark));
  }

  .photo-thread {
    display: grid;
    gap: 0.75rem;
    width: min(100%, 38rem);
  }

  .fallback-editor {
    display: grid;
    width: 100%;
    min-width: 0;
    gap: 1rem;
    padding: 1rem;
    border: 1px solid var(--border, #e5e7eb);
    border-radius: 0.75rem;
  }

  .fallback-editor > p {
    margin: 0;
    color: var(--muted-foreground, #6b7280);
    font-size: 0.85rem;
  }

  .unsupported-preview {
    display: grid;
    width: min(100%, 36rem);
    min-height: 14rem;
    place-content: center;
    gap: 0.45rem;
    border: 1px solid var(--border, #e5e7eb);
    border-radius: 0.75rem;
    background: var(--background, #fff);
    color: var(--foreground, #171717);
    padding: 2rem;
    text-align: center;
  }

  .unsupported-preview p {
    max-width: 28rem;
    margin: 0;
    color: var(--muted-foreground, #6b7280);
    font-size: 0.85rem;
    line-height: 1.5;
  }
</style>
