<script lang="ts">
	import ColorPicker from '@openpost/ui/components/color-picker';
	import { themeColorHex } from '@openpost/ui/themes/builder';
	import type { ThemeManifest } from '@openpost/ui/themes/contracts';
	import { draft } from '#lib/theme/draft.svelte.ts';

	/**
	 * A colour of the theme. A picker moves faster than a page can be drawn, so the theme takes
	 * one colour a frame, and the last one always arrives.
	 */
	interface Props {
		label: string;
		color: string;
		change: (from: ThemeManifest, color: string) => ThemeManifest | undefined;
		/** Tells what became of the colour that was asked for. */
		onchanged?: (asked: string, taken: boolean) => void;
		/** Draws the color as a text or a border on this fill. */
		on?: string;
		border?: boolean;
		class?: string;
	}

	let {
		label,
		color,
		change,
		onchanged,
		on,
		border = false,
		class: className = ''
	}: Props = $props();
	let waiting: string | undefined;
	let frame = 0;

	function take() {
		cancelAnimationFrame(frame);
		frame = 0;
		if (waiting === undefined) return;
		const asked = waiting;
		waiting = undefined;
		const taken = draft.drag(label, (from) => change(from, asked));
		onchanged?.(asked, taken);
	}

	$effect(() => () => cancelAnimationFrame(frame));
</script>

<span class="relative inline-flex">
	<ColorPicker
		variant="swatch"
		{label}
		value={themeColorHex(color) ?? '#000000'}
		swatchColor={color}
		triggerClass={className}
		onChange={(next) => {
			waiting = next;
			frame ||= requestAnimationFrame(take);
		}}
		onCommit={(next) => {
			waiting = next;
			take();
			draft.drop();
		}}
	/>
	{#if on}
		<span class="pointer-events-none absolute inset-[5px] rounded-sm bg-card" aria-hidden="true">
			<span
				class="grid size-full place-items-center rounded-sm border-[3px] text-sm/none font-semibold"
				style:background={on}
				style:color
				style:border-color={border ? color : 'transparent'}
			>
				{border ? '' : 'A'}
			</span>
		</span>
	{/if}
</span>
