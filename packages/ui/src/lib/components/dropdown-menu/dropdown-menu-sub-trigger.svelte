<script lang="ts">
	import { menuSubTriggerClass, SUBMENU_OPEN_DELAY_MS } from '../menu-styles.js';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import { ThemeIcon } from '../../themes/icons/index.js';
	import { cn } from '../../utils.js';

	let {
		ref = $bindable(null),
		class: className,
		inset,
		openDelay = SUBMENU_OPEN_DELAY_MS,
		children,
		...restProps
	}: DropdownMenuPrimitive.SubTriggerProps & {
		inset?: boolean;
	} = $props();
</script>

<DropdownMenuPrimitive.SubTrigger
	bind:ref
	data-slot="dropdown-menu-sub-trigger"
	data-inset={inset}
	{openDelay}
	class={cn(menuSubTriggerClass, className)}
	{...restProps}
>
	{@render children?.()}
	<ThemeIcon role="chevron-right" class="ms-auto text-muted-foreground" />
</DropdownMenuPrimitive.SubTrigger>
