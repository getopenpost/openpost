<script lang="ts">
	import { menuSeparatorClass } from '../menu-styles.js';
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: MenubarPrimitive.SeparatorProps = $props();
</script>

<MenubarPrimitive.Separator
	bind:ref
	data-slot="menubar-separator"
	class={cn(menuSeparatorClass, className)}
	{...restProps}
/>
