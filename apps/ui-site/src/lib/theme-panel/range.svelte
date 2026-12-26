<script lang="ts">
	import { Slider } from '@openpost/ui/components/slider';
	import type { ThemeManifest } from '@openpost/ui/themes/contracts';
	import { draft } from '#lib/theme/draft.svelte.ts';

	/** A size or amount. Dragging it is one step to undo. */
	interface Props {
		label: string;
		value: number;
		min: number;
		max: number;
		step?: number;
		/** The value in words, such as `16 px`. */
		format?: (value: number) => string;
		change: (from: ThemeManifest, value: number) => ThemeManifest;
	}

	let {
		label,
		value,
		min,
		max,
		step = 1,
		format = (amount) => `${amount} px`,
		change
	}: Props = $props();
</script>

<div class="grid min-h-9 grid-cols-[1fr_8rem_3rem] items-center gap-2 text-sm">
	<span class="truncate">{label}</span>
	<Slider
		{value}
		{min}
		{max}
		{step}
		ariaLabel={label}
		ariaValueText={format(value)}
		onValueChange={(next) => draft.drag(label, (from) => change(from, next))}
		onValueCommit={() => draft.drop()}
	/>
	<span class="text-end text-xs text-muted-foreground tabular-nums">{format(value)}</span>
</div>
