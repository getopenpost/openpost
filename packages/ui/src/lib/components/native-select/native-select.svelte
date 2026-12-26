<script lang="ts">
	import type { HTMLSelectAttributes } from 'svelte/elements';
	import { cn, type WithElementRef } from '../../utils.js';
	import { fieldClass, type FieldSize } from '../field-styles.js';

	let {
		ref = $bindable(null),
		value = $bindable(),
		children,
		size = 'default',
		class: className,
		...restProps
	}: WithElementRef<Omit<HTMLSelectAttributes, 'size'>> & {
		/** Height, text, padding and corners together. `xs` is for editor panels. */
		size?: FieldSize;
	} = $props();
</script>
<select
	bind:this={ref}
	bind:value
	data-slot="select-trigger"
	data-size={size}
	class={cn(fieldClass(size), 'w-full min-w-0', size === 'xs' ? 'pe-7' : 'pe-9', className)}
	{...restProps}
>
	{@render children?.()}
</select>
