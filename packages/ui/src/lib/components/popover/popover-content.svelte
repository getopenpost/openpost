<script lang="ts">
  import { Popover as PopoverPrimitive } from "bits-ui";
  import { initialWithoutKeyboard, preserveOpeningFocus } from "../opening-focus";
  import { cn } from "../../utils.js";

  let {
    ref = $bindable(null),
    class: className,
    align = "center",
    sideOffset = 4,
    collisionPadding = 8,
    onOpenAutoFocus,
    ...restProps
  }: PopoverPrimitive.ContentProps = $props();
  function handleOpenAutoFocus(event: Event) {
    preserveOpeningFocus(event, () => ref, onOpenAutoFocus, {
      initial: initialWithoutKeyboard,
    });
  }
</script>

<PopoverPrimitive.Portal>
  <PopoverPrimitive.Content
    bind:ref
    data-slot="popover-content"
    {align}
    {sideOffset}
    {collisionPadding}
    onOpenAutoFocus={handleOpenAutoFocus}
    class={cn(
      "z-50 w-72 max-w-[calc(100vw-1rem)] max-h-(--bits-popover-content-available-height) overflow-y-auto overscroll-contain wrap-anywhere origin-(--bits-popover-content-transform-origin) rounded-xl border border-border bg-popover p-4 text-(length:--app-text-ui)/relaxed text-popover-foreground shadow-(--theme-shadow-popover) outline-none",
      "transition-[opacity,scale] duration-(--theme-duration-normal) ease-(--theme-easing) starting:scale-97 starting:opacity-0 data-closed:pointer-events-none! data-closed:scale-97 data-closed:opacity-0 data-closed:duration-(--theme-motion-exit-duration) motion-reduce:transition-none",
      className,
    )}
    {...restProps}
  />
</PopoverPrimitive.Portal>
