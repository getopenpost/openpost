<script lang="ts">
  import { previewLabels } from "./labels";
  import "./brand-accents.css";
  import { previewEditing } from "./editing";
  import type { PreviewSegment } from "./model";
  import Link2 from "@lucide/svelte/icons/link-2";
  import type { PreviewCard, PreviewPlatformKey } from "./model";
  import PreviewAvatar from "./PreviewAvatar.svelte";
  import VerifiedBadge from "./VerifiedBadge.svelte";
  const t = previewLabels();

  const editing = previewEditing();

  interface Props {
    card: PreviewCard;
    platform: PreviewPlatformKey;
    segment?: PreviewSegment;
  }

  let { card, platform, segment }: Props = $props();
  // Discord and Telegram head an embed with the page's own name; the rest show its domain.
  const source = $derived(
    platform === "discord" || platform === "telegram"
      ? (card.siteName ?? card.domain)
      : card.domain,
  );
</script>

{#snippet display()}
      {#if source}<span class="source">{source}</span>{/if}
      <strong>{card.title}</strong>
      {#if card.description}<p>{card.description}</p>{/if}
{/snippet}

<div
  class={["preview-attachment", `platform-${platform}`, `kind-${card.kind}`]}
>
  {#if card.kind === "quote"}
    <div class="quote-header">
      {#if card.author}
        <PreviewAvatar identity={card.author} size={22} />
        <strong>{card.author.displayName}</strong>
        {#if card.author.verified}<VerifiedBadge {platform} />{/if}
        <span><bdi dir="ltr">@{card.author.handle.replace(/^@/u, "")}</bdi></span>
      {:else}
        <Link2 aria-hidden="true" />
        <strong>{t().quotedPost}</strong>
      {/if}
    </div>
    <p>{card.title}</p>
    {#if card.description}<span>{card.description}</span>{/if}
  {:else}
    {#if card.imageUrl}<img
        src={card.imageUrl}
        alt=""
        loading="lazy"
        referrerpolicy="no-referrer"
        onerror={(event) => event.currentTarget.remove()}
      />{/if}
    <div class="link-copy">
      {#if editing()?.card && segment}{@render editing()!.card!(card, segment, display)}{:else}
      {@render display()}
      {/if}
    </div>
  {/if}
</div>

<style>
  .preview-attachment {
    overflow: hidden;
    margin-top: 0.75rem;
    border: 1px solid var(--native-border, #cfd9de);
    border-radius: 1rem;
    background: var(--native-surface, #fff);
    color: var(--native-fg, #0f1419);
  }

  .preview-attachment:not(.kind-quote) {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }

  .preview-attachment:not(.kind-quote):has(> img) {
    grid-template-columns: minmax(7.5rem, 34%) minmax(0, 1fr);
  }

  .preview-attachment > img {
    width: 100%;
    height: 100%;
    min-height: 7.5rem;
    object-fit: cover;
  }

  .link-copy {
    display: grid;
    align-content: center;
    gap: 0.16rem;
    min-width: 0;
    padding: 0.75rem 0.9rem;
  }

  .link-copy > span,
  .link-copy > p {
    margin: 0;
    color: var(--native-muted, #536471);
    font-size: 0.78rem;
    line-height: 1.35;
  }

  .link-copy > strong {
    overflow: hidden;
    font-size: 0.9rem;
    line-height: 1.35;
    text-overflow: ellipsis;
    overflow-wrap: anywhere;
  }

  .kind-quote {
    display: grid;
    gap: 0.35rem;
    padding: 0.75rem;
  }

  .quote-header {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.8rem;
  }

  .quote-header :global(svg) {
    width: 1rem;
    height: 1rem;
  }

  .quote-header span {
    overflow: hidden;
    color: var(--native-muted, #536471);
    text-overflow: ellipsis;
    overflow-wrap: anywhere;
  }

  .kind-quote > p {
    margin: 0;
    font-size: 0.88rem;
    line-height: 1.4;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .kind-quote > span {
    color: var(--native-muted, #536471);
    font-size: 0.76rem;
  }

  .platform-linkedin,
  .platform-facebook {
    border-radius: 0;
  }

  .platform-linkedin:not(.kind-quote) {
    border-inline: 0;
  }

  .platform-mastodon {
    border-color: var(--native-border, #393f4f);
    border-radius: 0.5rem;
  }

  .platform-bluesky {
    border-radius: 0.75rem;
  }

  .platform-discord {
    width: min(100%, 32rem);
    border: 0;
    border-left: 4px solid var(--openpost-preview-accent-discord);
    border-radius: 0.25rem;
    background: light-dark(#f2f3f5, #2b2d31);
    color: var(--native-fg, #f2f3f5);
  }

  .platform-discord .link-copy > span,
  .platform-discord .link-copy > p {
    color: var(--native-muted, #b5bac1);
  }
  .platform-facebook:not(.kind-quote):has(> img),
  .platform-linkedin:not(.kind-quote):has(> img),
  .platform-bluesky:not(.kind-quote):has(> img),
  .platform-mastodon:not(.kind-quote):has(> img),
  .platform-threads:not(.kind-quote):has(> img),
  .platform-discord:not(.kind-quote):has(> img),
  .platform-telegram:not(.kind-quote):has(> img) {
    grid-template-columns: minmax(0, 1fr);
  }
  .platform-facebook > img,
  .platform-linkedin > img,
  .platform-bluesky > img,
  .platform-mastodon > img,
  .platform-threads > img {
    aspect-ratio: 1.91;
    min-height: 0;
  }
  .platform-facebook .source {
    text-transform: uppercase;
  }
  .platform-discord .source {
    font-size: 0.75rem;
  }
  .platform-discord .link-copy > strong {
    color: var(--native-link, #00a8fc);
  }
  /* Discord and Telegram put the large image under the text. */
  .platform-discord > img,
  .platform-telegram > img {
    order: 1;
    aspect-ratio: 1.91;
    width: calc(100% - 1.5rem);
    min-height: 0;
    margin: 0 0.75rem 0.75rem;
    border-radius: 0.5rem;
  }
  .platform-telegram {
    border: 0;
    border-left: 3px solid light-dark(#168acd, var(--openpost-preview-accent-telegram-dark));
    border-radius: 0.25rem;
    background: light-dark(rgb(22 138 205 / 8%), rgb(106 179 243 / 10%));
    color: inherit;
    margin-top: 0.4rem;
  }
  .platform-telegram .link-copy {
    padding: 0.35rem 0.6rem;
  }
  .platform-telegram .source {
    color: light-dark(#0f6a9e, var(--openpost-preview-accent-telegram-dark));
    font-weight: 600;
    font-size: 0.85rem;
  }
  .platform-telegram > img {
    width: calc(100% - 1.2rem);
    margin: 0 0.6rem 0.5rem;
  }
  .platform-facebook .link-copy,
  .platform-linkedin .link-copy {
    background: var(--native-soft, #f0f2f5);
  }
  .platform-x:not(.kind-quote):has(> img) {
    position: relative;
    grid-template-columns: 1fr;
  }
  .platform-x > img {
    aspect-ratio: 1.91;
  }
  .platform-x:not(.kind-quote):has(> img) .link-copy {
    position: absolute;
    bottom: 0.5rem;
    left: 0.5rem;
    max-width: calc(100% - 1rem);
    padding: 0.2rem 0.4rem;
    border-radius: 0.25rem;
    background: rgb(0 0 0 / 75%);
    color: #fff;
  }
  .platform-x:not(.kind-quote):has(> img) .link-copy > span {
    color: #fff;
  }
  .platform-x:not(.kind-quote):has(> img) .link-copy > strong,
  .platform-x:not(.kind-quote):has(> img) .link-copy > p {
    display: none;
  }
  .quote-header strong {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
