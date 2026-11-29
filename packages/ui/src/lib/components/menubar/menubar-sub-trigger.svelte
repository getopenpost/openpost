<script lang="ts">
	import { menuSubTriggerClass, SUBMENU_OPEN_DELAY_MS } from '../menu-styles.js';
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import { cn, type WithoutChild } from '../../utils.js';
	import { ThemeIcon } from '../../themes/icons/index.js';

	let {
		ref = $bindable(null),
		class: className,
		inset = undefined,
		openDelay = SUBMENU_OPEN_DELAY_MS,
		children,
		...restProps
	}: WithoutChild<MenubarPrimitive.SubTriggerProps> & {
		inset?: boolean;
	} = $props();
</script>

<MenubarPrimitive.SubTrigger
	bind:ref
	data-slot="menubar-sub-trigger"
	data-inset={inset}
	{openDelay}
	class={cn(menuSubTriggerClass, className)}
	{...restProps}
>
	{@render children?.()}
	<ThemeIcon role="chevron-right" class="ms-auto text-muted-foreground" />
</MenubarPrimitive.SubTrigger>
