<script module lang="ts">
  import "./brand-accents.css";
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import ArrowDown from "@lucide/svelte/icons/arrow-down";
  import BarChart3 from "@lucide/svelte/icons/chart-no-axes-column-increasing";
  import Bookmark from "@lucide/svelte/icons/bookmark";
  import Download from "@lucide/svelte/icons/download";
  import HandHeart from "@lucide/svelte/icons/hand-heart";
  import Heart from "@lucide/svelte/icons/heart";
  import MessageCircle from "@lucide/svelte/icons/message-circle";
  import MoreHorizontal from "@lucide/svelte/icons/ellipsis";
  import Quote from "@lucide/svelte/icons/quote";
  import Repeat2 from "@lucide/svelte/icons/repeat-2";
  import Send from "@lucide/svelte/icons/send";
  import Share2 from "@lucide/svelte/icons/share-2";
  import Star from "@lucide/svelte/icons/star";
  import ThumbsDown from "@lucide/svelte/icons/thumbs-down";
  import ThumbsUp from "@lucide/svelte/icons/thumbs-up";
  import Upload from "@lucide/svelte/icons/upload";
  import type { PreviewLabelKey } from "./labels";
  import type { PreviewPlatformKey } from "./model";

  interface Action {
    label: PreviewLabelKey;
    icon: typeof Heart;
  }

  type ActionPolicy =
    | { layout: "icons" | "labels"; items: readonly Action[] }
    | { layout: "community"; commentFirst: boolean; items: readonly Action[] };

  const action = (label: PreviewLabelKey, icon: Action["icon"]): Action => ({ label, icon });
  const upvote = action("upvote", ArrowUp);
  const downvote = action("downvote", ArrowDown);
  const reply = action("reply", MessageCircle);
  const repost = action("repost", Repeat2);
  const like = action("like", Heart);
  const approval = action("like", ThumbsUp);
  const dislike = action("dislike", ThumbsDown);
  const bookmark = action("bookmark", Bookmark);
  const save = action("save", Bookmark);
  const share = action("share", Share2);
  const comment = action("comment", MessageCircle);
  const download = action("download", Download);
  const more = action("more", MoreHorizontal);

  const icons = (...items: Action[]): ActionPolicy => ({ layout: "icons", items });
  const labels = (...items: Action[]): ActionPolicy => ({ layout: "labels", items });
  const federatedCommunity: ActionPolicy = {
    layout: "community",
    commentFirst: true,
    items: [more],
  };
  const policies: Partial<Record<PreviewPlatformKey, ActionPolicy>> = {
    x: icons(reply, repost, like, action("views", BarChart3), bookmark, action("share", Upload)),
    mastodon: icons(reply, action("boost", Repeat2), action("favorite", Star), bookmark, more),
    pixelfed: icons(like, comment, action("share", Repeat2), save),
    bluesky: icons(reply, repost, like, more),
    devnull: icons(action("star", Star), action("quote", Quote), reply, more),
    linkedin: icons(approval, comment, repost, action("send", Send)),
    threads: icons(like, reply, repost, action("share", Send)),
    instagram: icons(like, comment, action("share", Send), save),
    facebook: labels(approval, comment, share),
    youtube: labels(approval, dislike, share, download, save, more),
    tiktok: icons(like, comment, save, share),
    peertube: labels(approval, dislike, action("support", HandHeart), share, download, more),
    discord: icons(action("addReaction", Heart), reply, more),
    reddit: { layout: "community", commentFirst: false, items: [share, save, more] },
    lemmy: federatedCommunity,
    piefed: federatedCommunity,
  };
  const empty = icons();
</script>

<script lang="ts">
  import { previewLabels } from "./labels";
  import { previewEditing } from "./editing";
  const t = previewLabels();

  const editing = previewEditing();

  interface Props {
    platform: PreviewPlatformKey;
    vertical?: boolean;
    compact?: boolean;
  }

  let { platform, vertical = false, compact = false }: Props = $props();

  const policy = $derived(policies[platform] ?? empty);
  const showText = $derived(!vertical && policy.layout === "labels");
</script>

{#snippet communityCommentAction()}
  <span class="action" title={t().comments}>
    <span class="icon" aria-hidden="true"><MessageCircle /></span>
    <strong class="count">0</strong>
    <span class="sr-only">{t().comments}</span>
  </span>
{/snippet}

{#snippet actionItem(item: Action, community = false)}
  <span class="action" title={t()[item.label]}>
    <span class="icon" aria-hidden="true"><item.icon /></span>
    {#if !community && vertical}
      <small>{t()[item.label]}</small>
    {:else if !community && showText}
      <span>{t()[item.label]}</span>
    {:else}
      <span class="sr-only">{t()[item.label]}</span>
    {/if}
  </span>
{/snippet}

{#if !editing()}
  <div
    class={[
      "preview-actions",
      `platform-${platform}`,
      policy.layout === "community" && "community-actions",
      vertical && "vertical-actions",
      showText && "with-labels",
      compact && "compact",
    ]}
    aria-label={t().postActions}
  >
    {#if policy.layout === "community"}
      {#if policy.commentFirst}{@render communityCommentAction()}{/if}
      <span class="vote-pill" title={t().votes}>
        {@render actionItem(upvote, true)}
        <strong class="count score">0</strong>
        {@render actionItem(downvote, true)}
      </span>
      {#if !policy.commentFirst}{@render communityCommentAction()}{/if}
    {/if}
    {#each policy.items as item (item.label)}
      {@render actionItem(item, policy.layout === "community")}
    {/each}
  </div>
{/if}

<style>
  .preview-actions {
    display: flex;
    min-width: 0;
    align-items: center;
    justify-content: space-between;
    gap: 0.35rem;
    color: var(--native-muted, #536471);
  }

  .action {
    display: inline-flex;
    min-width: 0;
    min-height: 2.5rem;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    font-size: 0.78rem;
    font-weight: 600;
  }

  .icon {
    display: grid;
    width: 2rem;
    height: 2rem;
    place-items: center;
    border-radius: 50%;
  }

  .icon :global(svg) {
    width: 1.22rem;
    height: 1.22rem;
    stroke-width: 1.85;
  }

  .platform-x .icon :global(svg) {
    width: 1.15rem;
    height: 1.15rem;
  }

  .platform-instagram,
  .platform-pixelfed,
  .platform-threads {
    color: var(--native-fg, #0f1419);
  }

  .platform-instagram .icon :global(svg),
  .platform-threads .icon :global(svg) {
    width: 1.48rem;
    height: 1.48rem;
    stroke-width: 1.8;
  }

  .platform-mastodon .icon :global(svg) {
    fill: transparent;
    stroke-width: 2;
  }

  .with-labels {
    color: var(--native-muted, #666);
  }

  .with-labels .action {
    flex: 1 1 0;
    padding-inline: 0.35rem;
  }

  .platform-youtube.with-labels {
    justify-content: flex-start;
    gap: 0.5rem;
    color: var(--native-fg, #0f0f0f);
  }

  .platform-youtube.with-labels .action {
    flex: 0 0 auto;
    min-height: 2.25rem;
    border-radius: 999px;
    background: var(--native-soft, #f2f2f2);
    padding: 0 0.75rem 0 0.35rem;
  }

  .vertical-actions {
    display: grid;
    justify-items: center;
    gap: 0.7rem;
    color: white;
    filter: drop-shadow(0 1px 1px rgb(0 0 0 / 55%));
  }

  .vertical-actions .action {
    display: grid;
    min-height: auto;
    justify-items: center;
    gap: 0.1rem;
  }

  .vertical-actions .icon {
    width: 2.75rem;
    height: 2.75rem;
    background: rgb(20 20 20 / 32%);
  }

  .vertical-actions .icon :global(svg) {
    width: 1.65rem;
    height: 1.65rem;
  }

  .vertical-actions small {
    font-size: 0.68rem;
    font-weight: 700;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  @container (max-width: 32rem) {
    .with-labels .action {
      gap: 0.3rem;
      font-size: 0.7rem;
    }

    .platform-youtube.with-labels .action:nth-child(n + 5) {
      display: none;
    }
  }
  @container (max-width: 22rem) {
    .with-labels .action {
      flex-direction: column;
      gap: 0;
      padding: 0;
      font-size: 0.63rem;
    }
    .with-labels .icon {
      height: 1.65rem;
    }
  }
  .platform-reddit {
    color: var(--native-fg);
  }
  .community-actions {
    justify-content: flex-start;
    gap: 0.6rem;
    color: var(--native-muted, #7c7c7c);
  }
  .community-actions .action {
    min-height: 2.25rem;
    gap: 0.3rem;
  }
  .community-actions .icon {
    width: 1.75rem;
    height: 1.75rem;
  }
  .community-actions .icon :global(svg) {
    width: 1.05rem;
    height: 1.05rem;
    stroke-width: 2;
  }
  .community-actions .count {
    color: var(--native-fg, #1a1a1b);
    font-size: 0.78rem;
    font-weight: 700;
    line-height: 1;
  }
  .vote-pill {
    display: inline-flex;
    align-items: center;
    border-radius: 999px;
    background: var(--native-soft, #f2f2f2);
    padding: 0.1rem 0.2rem;
  }
  .vote-pill .action {
    min-height: 2rem;
  }
  .platform-lemmy .vote-pill,
  .platform-piefed .vote-pill {
    background: transparent;
    padding-inline: 0;
  }
  .platform-lemmy .vote-pill .icon,
  .platform-piefed .vote-pill .icon {
    width: 1.5rem;
    height: 1.5rem;
  }
  .platform-reddit .vote-pill .action:first-child:hover {
    color: var(--openpost-preview-accent-reddit);
  }
  .platform-reddit .vote-pill .action:last-child:hover {
    color: #7193ff;
  }
  .platform-reddit .action:hover {
    background: var(--native-soft, #f2f2f2);
  }
</style>
