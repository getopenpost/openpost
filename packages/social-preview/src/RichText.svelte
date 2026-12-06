<script lang="ts">
  import type { PreviewPlatformKey } from "./model";
  import { richTextTokens } from "./rich-text";

  interface Props {
    text: string;
    platform: PreviewPlatformKey;
  }

  let { text, platform }: Props = $props();
  const tokens = $derived(richTextTokens(text, platform));
</script>

{#each tokens as token (token.start)}{#if token.kind === "url"}<a
      class="rt-entity rt-url"
      href={token.text}
      title={token.display ? token.text : undefined}
      target="_blank"
      rel="noopener noreferrer nofollow">{token.display ?? token.text}</a
    >{:else if token.kind === "text"}{token.text}{:else}<span
      class={["rt-entity", `rt-${token.kind}`]}>{token.text}</span
    >{/if}{/each}
