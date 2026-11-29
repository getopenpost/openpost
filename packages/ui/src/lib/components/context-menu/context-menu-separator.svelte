<script lang="ts">
	import { menuSeparatorClass } from '../menu-styles.js';
	import { cn } from '../../utils.js';
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: ContextMenuPrimitive.SeparatorProps = $props();
</script>

<ContextMenuPrimitive.Separator
	bind:ref
	data-slot="context-menu-separator"
	class={cn(menuSeparatorClass, className)}
	{...restProps}
/>
