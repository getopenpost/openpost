<script lang="ts">
  import type { PreviewMentionRange, PreviewPlatformKey } from "./model";
  import { richTextTokens } from "./rich-text";

  interface Props {
    text: string;
    platform: PreviewPlatformKey;
    mentions?: readonly PreviewMentionRange[];
  }

  let { text, platform, mentions }: Props = $props();
  const tokens = $derived(richTextTokens(text, platform, mentions));
</script>

{#each tokens as token (token.start)}{#if token.kind === "url"}<a
      class="rt-entity rt-url"
      href={token.href ?? token.text}
      title={token.display ? (token.href ?? token.text) : undefined}
      target="_blank"
      rel="noopener noreferrer nofollow">{token.display ?? token.text}</a
    >{:else if token.kind === "text"}{token.text}{:else}<span
      class={["rt-entity", `rt-${token.kind}`]}>{token.text}</span
    >{/if}{/each}
