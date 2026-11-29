<script lang="ts">
	import { menuSubTriggerClass, SUBMENU_OPEN_DELAY_MS } from '../menu-styles.js';
	import { cn } from '../../utils.js';
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';
	import { ThemeIcon } from '../../themes/icons/index.js';

	let {
		ref = $bindable(null),
		class: className,
		inset,
		openDelay = SUBMENU_OPEN_DELAY_MS,
		children,
		...restProps
	}: ContextMenuPrimitive.SubTriggerProps & { inset?: boolean } = $props();
</script>

<ContextMenuPrimitive.SubTrigger
	bind:ref
	data-slot="context-menu-sub-trigger"
	data-inset={inset}
	{openDelay}
	class={cn(menuSubTriggerClass, className)}
	{...restProps}
>
	{@render children?.()}
	<ThemeIcon role="chevron-right" class="ms-auto text-muted-foreground" />
</ContextMenuPrimitive.SubTrigger>
