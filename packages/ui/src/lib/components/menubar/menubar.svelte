<script lang="ts">
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';
	import { documentDirection } from '../menu-styles.js';

	let {
		ref = $bindable(null),
		class: className,
		dir = documentDirection(),
		...restProps
	}: MenubarPrimitive.RootProps = $props();
</script>

<MenubarPrimitive.Root
	bind:ref
	{dir}
	data-slot="menubar"
	class={cn('flex h-9 items-center rounded-lg border p-1', className)}
	{...restProps}
/>
