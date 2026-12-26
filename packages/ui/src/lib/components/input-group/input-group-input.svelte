<script lang="ts">
	import { cn } from '../../utils.js';
	import type { ComponentProps } from 'svelte';
	import { Input } from '../input/index.js';

	let {
		ref = $bindable(null),
		value = $bindable(),
		class: className,
		...props
	}: ComponentProps<typeof Input> = $props();
</script>

<Input
	bind:ref
	data-slot="input-group-control"
	class={cn(
		'h-full min-h-0 flex-1 self-stretch rounded-none border-0 bg-transparent px-(--field-gutter) text-[length:inherit] leading-[inherit] text-inherit shadow-none ring-0 hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0 disabled:bg-transparent disabled:text-inherit aria-invalid:ring-0 dark:aria-invalid:ring-0 [@media(pointer:coarse)]:text-[length:inherit] [@media(pointer:coarse)]:min-h-0',
		className
	)}
	bind:value
	{...props}
/>
