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
		class: className,
		'data-slot': dataSlot = 'textarea',
		...restProps
	}: Props = $props();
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
			size === 'xs' ? 'min-h-12 py-1' : size === 'sm' ? 'min-h-14 py-1.5' : 'min-h-16 py-2'
		],
		className
	)}
	bind:value
	{...restProps}></textarea>
