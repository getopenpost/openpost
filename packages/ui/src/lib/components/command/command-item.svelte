<script lang="ts">
  import { Command as CommandPrimitive } from "bits-ui";
  import { cn } from "../../utils.js";
  import { ThemeIcon } from "../../themes/icons/index.js";

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: CommandPrimitive.ItemProps = $props();
</script>

<CommandPrimitive.Item
  bind:ref
  data-slot="command-item"
  data-cuelume-toggle="select"
  class={cn(
    "group/command-item relative flex min-h-9 min-w-0 wrap-anywhere cursor-default items-center gap-2 rounded-lg px-3 py-1.5 text-sm outline-hidden transition-colors duration-75 select-none in-data-[slot=dialog-content]:rounded-lg! data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-primary/10 data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-selected:*:[svg]:text-primary",
    className,
  )}
  {...restProps}
>
  {@render children?.()}
  <ThemeIcon
    role="check"
    class="cn-command-item-indicator ms-auto opacity-0 group-has-[[data-slot=command-shortcut]]/command-item:hidden group-data-[checked=true]/command-item:opacity-100"
  />
</CommandPrimitive.Item>
