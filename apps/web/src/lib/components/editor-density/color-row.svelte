<script lang="ts">
	/**
	 * Color control row on the shared color picker (brand colors first, from
	 * `brandColors` or the surrounding color-picker palette context).
	 *
	 * Gesture contract as in `control-gesture.ts`: pass `oninput` to preview
	 * while the picker is dragged (onbegin fires before the first preview),
	 * and write one history entry in `oncommit`, which fires once per pick.
	 */
	import type { ComponentProps, Snippet } from 'svelte';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import ControlRow from './control-row.svelte';

	type PickerProps = ComponentProps<typeof ColorPicker>;

	let {
		label,
		value,
		defaultValue,
		overridden = false,
		brandColors,
		disabled = false,
		tooltip,
		class: className = '',
		onbegin,
		oninput,
		oncommit,
		keyframe
	}: {
		label: string;
		/** Hex color, e.g. "#ffcc00". */
		value: string;
		defaultValue?: string;
		/** Marks a per-instance override, as in ControlRow. */
		overridden?: boolean;
		brandColors?: PickerProps['brandColors'];
		disabled?: boolean;
		tooltip?: string;
		class?: string;
		onbegin?: () => void;
		oninput?: (value: string) => void;
		oncommit: (value: string) => void;
		keyframe?: Snippet;
	} = $props();

	let previewing = false;
	const modified = $derived(
		defaultValue !== undefined && value.toLowerCase() !== defaultValue.toLowerCase()
	);

	function begin(): void {
		if (previewing) return;
		previewing = true;
		onbegin?.();
	}

	function commit(next: string): void {
		begin();
		previewing = false;
		oncommit(next);
	}
</script>

<ControlRow
	{label}
	{tooltip}
	{disabled}
	{modified}
	{overridden}
	{keyframe}
	class={className}
	onreset={() => defaultValue !== undefined && commit(defaultValue)}
>
	<ColorPicker
		{label}
		{value}
		{brandColors}
		{disabled}
		variant="field"
		live={oninput !== undefined}
		triggerClass="h-[var(--editor-22,22px)] min-w-0 flex-1 text-xs [@media(pointer:coarse)]:h-11"
		onChange={(next) => {
			if (!oninput) return;
			begin();
			oninput(next);
		}}
		onCommit={commit}
	/>
</ControlRow>
