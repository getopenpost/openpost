<script lang="ts">
	import { cn, type WithElementRef } from '../../utils.js';
	import {
		fieldHeightClass,
		fieldSurfaceClass,
		fieldTextClass,
		type FieldSize
	} from '../field-styles.js';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		ref = $bindable(null),
		size = 'default',
		class: className,
		children,
		...props
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
		/** Height, text, padding and corners together. `xs` is for editor panels. */
		size?: FieldSize;
	} = $props();

	/** The control and the addons read their inline padding from the group. */
	const gutters: Record<FieldSize, string> = {
		default: '[--field-gutter:--spacing(3)]',
		sm: '[--field-gutter:--spacing(2.5)]',
		xs: '[--field-gutter:--spacing(1.5)]'
	};
</script>

<div
	bind:this={ref}
	data-slot="input-group"
	data-size={size}
	role="group"
	class={cn(
		fieldSurfaceClass,
		fieldTextClass[size],
		fieldHeightClass[size],
		gutters[size],
		'group/input-group relative flex w-full min-w-0 items-center in-data-[slot=combobox-content]:focus-within:border-inherit in-data-[slot=combobox-content]:focus-within:ring-0 has-[[data-slot=input-group-control]:disabled]:border-transparent has-[[data-slot=input-group-control]:disabled]:bg-field-disabled has-[[data-slot=input-group-control]:disabled]:text-field-disabled-foreground has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:bg-field-focus has-[[data-slot=input-group-control]:focus-visible]:ring-2 has-[[data-slot=input-group-control]:focus-visible]:ring-ring/30 has-[[data-slot][aria-invalid=true]]:border-destructive has-[[data-slot][aria-invalid=true]]:ring-2 has-[[data-slot][aria-invalid=true]]:ring-destructive/20 has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>textarea]:h-auto dark:has-[[data-slot][aria-invalid=true]]:border-destructive/50 dark:has-[[data-slot][aria-invalid=true]]:ring-destructive/40 has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pe-1.5 has-[>[data-align=inline-start]]:[&>input]:ps-1.5',
		className
	)}
	{...props}
>
	{@render children?.()}
</div>
