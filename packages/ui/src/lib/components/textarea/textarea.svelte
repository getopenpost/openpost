<script lang="ts">
	import { cn, type WithElementRef, type WithoutChildren } from '../../utils.js';
	import {
		fieldPaddingClass,
		fieldStateClass,
		fieldSurfaceClass,
		fieldTextClass,
		type FieldSize
	} from '../field-styles.js';
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	type Props = WithoutChildren<WithElementRef<HTMLTextareaAttributes>> & {
		unstyled?: boolean;
		/** Text, padding and corners together. `xs` is for editor panels. */
		size?: FieldSize;
	};

	let {
		ref = $bindable(null),
		value = $bindable(),
		unstyled = false,
		size = 'default',
		rows,
		class: className,
		'data-slot': dataSlot = 'textarea',
		...restProps
	}: Props = $props();

	/** The field grows with its text, which makes browsers ignore `rows`, so it sets the least height. */
	const rowsClass: Record<FieldSize, string> = {
		default: 'min-h-[calc(var(--rows)*1lh+1rem+2px)]',
		sm: 'min-h-[calc(var(--rows)*1lh+0.75rem+2px)]',
		xs: 'min-h-[calc(var(--rows)*1lh+0.5rem+2px)]'
	};
</script>

<textarea
	bind:this={ref}
	data-slot={dataSlot}
	data-size={size}
	class={cn(
		!unstyled && [
			fieldSurfaceClass,
			fieldStateClass,
			fieldTextClass[size],
			fieldPaddingClass[size],
			'flex field-sizing-content w-full resize-none placeholder:text-muted-foreground',
			size === 'xs' ? 'py-1' : size === 'sm' ? 'py-1.5' : 'py-2',
			rows
				? rowsClass[size]
				: size === 'xs'
					? 'min-h-12'
					: size === 'sm'
						? 'min-h-14'
						: 'min-h-16'
		],
		className
	)}
	{rows}
	style:--rows={rows}
	bind:value
	{...restProps}></textarea>
