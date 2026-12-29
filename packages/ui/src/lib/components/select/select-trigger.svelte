<script lang="ts">
  import { Select as SelectPrimitive } from "bits-ui";
  import { cn, type WithoutChild } from "../../utils.js";
  import { fieldClass, type FieldSize } from "../field-styles.js";
  import { ThemeIcon } from "../../themes/icons/index.js";

  let {
    ref = $bindable(null),
    class: className,
    children,
    size = "default",
    ...restProps
  }: WithoutChild<SelectPrimitive.TriggerProps> & {
    /** Height, text, padding and corners together. `xs` is for editor panels. */
    size?: FieldSize;
  } = $props();
</script>

<SelectPrimitive.Trigger
  bind:ref
  data-slot="select-trigger"
  data-size={size}
  data-cuelume-toggle="toggle"
  class={cn(
    fieldClass(size),
    "flex w-fit min-w-0 max-w-full items-center justify-between gap-2 wrap-anywhere whitespace-normal h-auto aria-expanded:border-ring aria-expanded:bg-field-focus data-placeholder:text-muted-foreground *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
    size === "xs"
      ? "min-h-6 gap-1"
      : size === "sm"
        ? "min-h-[var(--theme-compact-control-height)]"
        : "min-h-[var(--theme-control-height)]",
    className,
  )}
  {...restProps}
>
  {@render children?.()}
  <ThemeIcon
    role="chevron-down"
    class={cn("pointer-events-none text-muted-foreground", size === "xs" ? "size-3" : "size-3.5")}
  />
</SelectPrimitive.Trigger>
