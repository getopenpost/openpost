<script lang="ts">
	import type { HTMLInputAttributes, HTMLInputTypeAttribute } from 'svelte/elements';
	import { cn, type WithElementRef } from '../../utils.js';
	import { fieldClass, type FieldSize } from '../field-styles.js';

	type InputType = Exclude<HTMLInputTypeAttribute, 'file'>;

	type Props = WithElementRef<
		Omit<HTMLInputAttributes, 'type' | 'size'> &
			({ type: 'file'; files?: FileList } | { type?: InputType; files?: undefined })
	> & {
		/** Height, text, padding and corners together. `xs` is for editor panels. */
		size?: FieldSize;
	};

	let {
		ref = $bindable(null),
		value = $bindable(),
		type,
		files = $bindable(),
		size = 'default',
		class: className,
		'data-slot': dataSlot = 'input',
		dir = type === 'email' || type === 'url' || type === 'tel' ? 'ltr' : undefined,
		...restProps
	}: Props = $props();

	const inputClass = $derived(
		cn(
			fieldClass(size),
			'w-full min-w-0 file:inline-flex file:h-full file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none [@media(pointer:coarse)]:min-w-11'
		)
	);
	// A visually hidden input (usually a file picker opened by a button) drops the field look,
	// whose width, padding and touch minimums would otherwise outweigh sr-only and widen the page.
	const visuallyHidden = $derived(
		typeof className === 'string' && className.split(/\s+/).includes('sr-only')
	);
</script>

{#if type === 'file'}
	<input
		bind:this={ref}
		data-slot={dataSlot}
		data-size={size}
		class={cn(
			visuallyHidden ? undefined : inputClass,
			className
		)}
		type="file"
		bind:files
		{...restProps}
	/>
{:else}
	<input
		bind:this={ref}
		data-slot={dataSlot}
		data-size={size}
		class={cn(
			visuallyHidden ? undefined : inputClass,
			className
		)}
		{type}
		{dir}
		bind:value
		{...restProps}
	/>
{/if}
