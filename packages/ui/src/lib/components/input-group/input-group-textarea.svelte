<script lang="ts">
	import { cn } from '../../utils.js';
	import { Textarea } from '../textarea/index.js';
	import type { ComponentProps } from 'svelte';

	let {
		ref = $bindable(null),
		value = $bindable(),
		class: className,
		...props
	}: ComponentProps<typeof Textarea> = $props();
</script>

<Textarea
	bind:ref
	data-slot="input-group-control"
	class={cn(
		'flex-1 resize-none rounded-none border-0 bg-transparent px-(--field-gutter) text-[length:inherit] leading-[inherit] text-inherit shadow-none ring-0 hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0 disabled:bg-transparent disabled:text-inherit aria-invalid:ring-0 dark:aria-invalid:ring-0 [@media(pointer:coarse)]:text-[length:inherit]',
		className
	)}
	bind:value
	{...props}
/>
