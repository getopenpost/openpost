<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	const inputGroupButtonVariants = tv({
		// Button sets its own height from `md` up, so every size repeats its height there.
		base: 'flex items-center text-xs shadow-none',
		variants: {
			size: {
				xs: "h-6 gap-1 rounded-sm px-2 group-data-[size=xs]/input-group:h-5 group-data-[size=xs]/input-group:px-1.5 md:h-6 [&>svg:not([class*='size-'])]:size-3",
				sm: 'h-7 gap-1 rounded-sm px-2.5 md:h-7',
				'icon-xs':
					'size-6 rounded-sm p-0 group-data-[size=xs]/input-group:size-5 has-[>svg]:p-0 md:size-6',
				'icon-sm': 'size-7 rounded-sm p-0 has-[>svg]:p-0 md:size-7'
			}
		},
		defaultVariants: {
			size: 'xs'
		}
	});

	export type InputGroupButtonSize = VariantProps<typeof inputGroupButtonVariants>['size'];
</script>

<script lang="ts">
	import { cn } from '../../utils.js';
	import type { ComponentProps } from 'svelte';
	import { Button } from '../button/index.js';

	let {
		ref = $bindable(null),
		class: className,
		children,
		type = 'button',
		variant = 'ghost',
		size = 'xs',
		...restProps
	}: Omit<ComponentProps<typeof Button>, 'href' | 'size'> & {
		size?: InputGroupButtonSize;
	} = $props();
</script>

<Button
	bind:ref
	{type}
	data-size={size}
	{variant}
	class={cn(inputGroupButtonVariants({ size }), className)}
	{...restProps}
>
	{@render children?.()}
</Button>
