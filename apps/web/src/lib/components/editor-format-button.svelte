<!--
	One format card for every editor start page: the format's shape, its name,
	and its size and ratio. A custom card shows a dashed shape and its own hint.
-->
<script lang="ts">
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	let {
		label,
		width,
		height,
		detail,
		custom = false,
		disabled = false,
		busy = false,
		onclick,
		...rest
	}: {
		label: string;
		width: number;
		height: number;
		/** Replaces the size line, for example on a custom-size card. */
		detail?: string;
		custom?: boolean;
		disabled?: boolean;
		busy?: boolean;
		onclick?: HTMLButtonAttributes['onclick'];
	} & Pick<
		HTMLButtonAttributes,
		'id' | 'aria-expanded' | 'aria-haspopup' | 'aria-controls'
	> = $props();

	function greatestCommonDivisor(left: number, right: number): number {
		return right === 0 ? left : greatestCommonDivisor(right, left % right);
	}
	/** "16:9" when the terms stay small, otherwise "1.91:1" (1200 × 627 is not 400:209). */
	const ratio = $derived.by(() => {
		const divisor = greatestCommonDivisor(width, height) || 1;
		const [w, h] = [width / divisor, height / divisor];
		if (w <= 32 && h <= 32) return `${w}:${h}`;
		return width >= height
			? `${Number((width / height).toFixed(2))}:1`
			: `1:${Number((height / width).toFixed(2))}`;
	});
</script>

<button
	{...rest}
	type="button"
	{onclick}
	{disabled}
	class="flex min-h-24 min-w-0 items-center gap-3 rounded-xl border bg-card p-3 text-start transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60"
>
	<span
		class="flex size-12 shrink-0 items-center justify-center rounded-md bg-muted p-2"
		aria-hidden="true"
	>
		<span
			class="flex max-h-full max-w-full items-center justify-center rounded-xs border border-foreground/30 bg-background {custom
				? 'border-dashed'
				: ''}"
			style:aspect-ratio={`${width}/${height}`}
			style:height={height > width ? '100%' : 'auto'}
			style:width={width >= height ? '100%' : 'auto'}
		>
			{#if custom}<ThemeIcon role="add" class="size-3 text-muted-foreground" />{/if}
		</span>
	</span>
	<span class="min-w-0 flex-1"
		><span class="block text-sm font-medium">{label}</span><span
			class="mt-1 block text-xs text-muted-foreground"
			>{#if detail}{detail}{:else}<bdi dir="ltr">{width} × {height}</bdi> ·
				<bdi dir="ltr">{ratio}</bdi>{/if}</span
		></span
	>
	{#if busy}<ProtectedIcon
			icon="loading"
			class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
		/>{/if}
</button>
