<script lang="ts">
  import { mergeProps } from "bits-ui";
  import type { Snippet } from "svelte";
  import { Tip } from "./tooltip/index.js";

  let {
    props,
    label,
    blocked,
    children,
  }: {
    props: Record<string, unknown>;
    label: string;
    blocked: boolean;
    children: Snippet;
  } = $props();
  const reasonId = $props.id();
</script>

<Tip {label}>
  {#snippet trigger(tip)}
    <div
      {...mergeProps(tip, props)}
      aria-disabled={blocked || undefined}
      aria-describedby={blocked ? reasonId : undefined}
    >
      {@render children()}
      {#if blocked}
        <span id={reasonId} data-slot="menu-item-reason" hidden>{label}</span>
      {/if}
    </div>
  {/snippet}
</Tip>
