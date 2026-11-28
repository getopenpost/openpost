<script lang="ts" generics="T extends string">
	/** Enum control row for up to four options. One selection is one commit. */
	import type { Snippet } from 'svelte';
	import ControlRow from './control-row.svelte';
	import SegmentedControl, { type SegmentedOption } from './segmented-control.svelte';

	let {
		label,
		value,
		options,
		defaultValue,
		disabled = false,
		tooltip,
		class: className = '',
		onchange,
		keyframe
	}: {
		label: string;
		value: T | null;
		options: readonly SegmentedOption<T>[];
		defaultValue?: T;
		disabled?: boolean;
		tooltip?: string;
		class?: string;
		onchange: (value: T) => void;
		keyframe?: Snippet;
	} = $props();

	const modified = $derived(defaultValue !== undefined && value !== null && value !== defaultValue);
</script>

<ControlRow
	{label}
	{tooltip}
	{disabled}
	{modified}
	{keyframe}
	class={className}
	onreset={() => defaultValue !== undefined && onchange(defaultValue)}
>
	<SegmentedControl {label} {value} {options} {disabled} {onchange} />
</ControlRow>
