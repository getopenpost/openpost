<!--
	The one tooltip for a control: its name, an optional short explanation and its
	shortcut. Use it rarely: specialist editor tools, glyphs that are the only place a fact
	appears and disabled controls (say why). Never on frequent or familiar controls;
	docs/specs/calm-ux.md has the rules.
	The trigger snippet receives the props to spread onto the control.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Tooltip as TooltipPrimitive } from "bits-ui";
  import Root from "./tooltip.svelte";
  import Trigger from "./tooltip-trigger.svelte";
  import Content from "./tooltip-content.svelte";

  type TriggerProps = Parameters<NonNullable<TooltipPrimitive.TriggerProps["child"]>>[0]["props"];

  let {
    label,
    hint = "",
    shortcut = "",
    side = "bottom",
    disabled = false,
    trigger,
  }: {
    /** What the control is or does, as its name. */
    label: string;
    /** One short sentence of context, shown under the name. */
    hint?: string;
    /** Formatted shortcut, such as ⌘K. */
    shortcut?: string;
    side?: "top" | "bottom" | "left" | "right";
    /** Keep the tooltip from opening. The control stays mounted, so this can follow state
     *  such as an open menu without dropping the press or focus in progress. */
    disabled?: boolean;
    trigger: Snippet<[TriggerProps]>;
  } = $props();

  let open = $state(false);
  /** Built on first use, then kept so the tooltip can fade out. */
  let used = $state(false);

  // Omitted, not set to undefined: a spread undefined would still erase the control's own
  // data-slot, which theme recipes select on, and its own data-disabled. The tooltip's
  // data-disabled describes the tooltip, not the control.
  function controlProps(props: TriggerProps): TriggerProps {
    const {
      "data-slot": _slot,
      "data-disabled": _disabled,
      ...rest
    } = props as TriggerProps & { "data-slot"?: string; "data-disabled"?: unknown };
    return rest;
  }
</script>

<!-- The control stays mounted whatever `label` and `disabled` do, so a reason that comes and
     goes or a menu that opens on press never re-creates it mid-press or drops its focus. -->
<Root
  {disabled}
  bind:open={
    () => open && !!label,
    (value) => {
      open = value && !!label;
      used ||= open;
    }
  }
>
  <Trigger>
    {#snippet child({ props })}
      {@render trigger(controlProps(props))}
    {/snippet}
  </Trigger>
  {#if used}
    <Content
      {side}
      class={hint ? "max-w-[min(16rem,calc(100vw-1rem))] flex-col items-start gap-0.5" : undefined}
    >
      <span class="flex items-center gap-1.5">
        <span>{label}</span>
        {#if shortcut}<span class="text-background/70 tabular-nums">{shortcut}</span>{/if}
      </span>
      {#if hint}<span class="text-background/75">{hint}</span>{/if}
    </Content>
  {/if}
</Root>
