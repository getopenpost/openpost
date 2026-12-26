<script lang="ts">
	import { closeOnStoppedOutsidePress } from '../stopped-outside-press.svelte.js';
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';
	import { documentDirection } from '../menu-styles.js';

	let {
		ref = $bindable(null),
		value = $bindable(''),
		class: className,
		dir = documentDirection(),
		...restProps
	}: MenubarPrimitive.RootProps = $props();

	closeOnStoppedOutsidePress(
		() => value !== '',
		() => {
			value = '';
			restProps.onValueChange?.('');
		}
	);
</script>

<MenubarPrimitive.Root
	bind:ref
	bind:value
	{dir}
	data-slot="menubar"
	class={cn('flex h-9 items-center rounded-lg border p-1 [@media(pointer:coarse)]:h-auto', className)}
	{...restProps}
/>
