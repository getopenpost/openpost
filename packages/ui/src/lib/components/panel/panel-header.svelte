<script lang="ts">
  import { Dialog as PanelPrimitive } from "bits-ui";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { Button } from "../button/index.js";
  import { getUiMessages } from "../../messages.js";
  import { ThemeIcon } from "../../themes/icons/index.js";
  import { cn, type WithElementRef } from "../../utils.js";
  const m = getUiMessages();

  let {
    ref = $bindable(null),
    class: className,
    title,
    description,
    actions,
    showCloseButton = true,
    ...restProps
  }: WithElementRef<Omit<HTMLAttributes<HTMLDivElement>, "title" | "children">> & {
    title: string;
    description?: string | Snippet;
    /** Quiet icon buttons or a menu, beside the close button. */
    actions?: Snippet;
    showCloseButton?: boolean;
  } = $props();
</script>

<div
  bind:this={ref}
  data-slot="panel-header"
  class={cn(
    "flex shrink-0 items-start gap-1 px-(--panel-padding) pt-4 pb-3 max-sm:touch-none max-sm:select-none",
    className,
  )}
  {...restProps}
>
  <div class="grid min-w-0 flex-1 gap-0.5">
    <PanelPrimitive.Title
      data-slot="panel-title"
      class="text-base/snug font-semibold wrap-anywhere text-foreground"
    >
      {title}
    </PanelPrimitive.Title>
    {#if description}
      <PanelPrimitive.Description
        data-slot="panel-description"
        class="text-sm/relaxed wrap-anywhere text-muted-foreground"
      >
        {#if typeof description === "string"}{description}{:else}{@render description()}{/if}
      </PanelPrimitive.Description>
    {/if}
  </div>
  {#if actions || showCloseButton}
    <div class="-my-2.5 -me-2.5 flex shrink-0 items-center sm:-my-1 sm:-me-1.5">
      {@render actions?.()}
      {#if showCloseButton}
        <PanelPrimitive.Close data-slot="panel-close">
          {#snippet child({ props })}
            <Button
              variant="ghost"
              class="min-h-8 min-w-8 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
              size="icon-sm"
              {...props}
            >
              <ThemeIcon role="close" />
              <span class="sr-only">{m.common_close()}</span>
            </Button>
          {/snippet}
        </PanelPrimitive.Close>
      {/if}
    </div>
  {/if}
</div>
