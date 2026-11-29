<script lang="ts">
	import type { HTMLInputAttributes, HTMLInputTypeAttribute } from 'svelte/elements';
	import { cn, type WithElementRef } from '../../utils.js';

	type InputType = Exclude<HTMLInputTypeAttribute, 'file'>;

	type Props = WithElementRef<
		Omit<HTMLInputAttributes, 'type'> &
			({ type: 'file'; files?: FileList } | { type?: InputType; files?: undefined })
	>;

	let {
		ref = $bindable(null),
		value = $bindable(),
		type,
		files = $bindable(),
		class: className,
		'data-slot': dataSlot = 'input',
		dir = type === 'email' || type === 'url' || type === 'tel' ? 'ltr' : undefined,
		...restProps
	}: Props = $props();

	const fieldClass =
		'h-[var(--theme-control-height)] w-full min-w-0 rounded-md border border-field-border bg-field px-3 py-1 text-base text-field-foreground transition-colors [transition-duration:var(--theme-duration-fast)] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground hover:bg-field-hover focus-visible:border-ring focus-visible:bg-field-focus focus-visible:ring-2 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:border-transparent disabled:bg-field-disabled disabled:text-field-disabled-foreground aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 md:text-sm dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11';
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
		class={cn(
			visuallyHidden ? undefined : fieldClass,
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
		class={cn(
			visuallyHidden ? undefined : fieldClass,
			className
		)}
		{type}
		{dir}
		bind:value
		{...restProps}
	/>
{/if}
