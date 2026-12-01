<script lang="ts">
	/**
	 * Enum control row for more than four options (up to four use
	 * SegmentedRow). The list is portalled with collision flipping, so no
	 * scroll container clips it. One selection is one commit.
	 */
	import type { Snippet } from 'svelte';
	import AppSelect, { type AppSelectOption } from '#lib/components/app-select.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import ControlRow from './control-row.svelte';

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
		/** Selected value; null when a multi-selection is mixed. */
		value: string | null;
		options: AppSelectOption[];
		/** Shows the reset arrow while the value differs from it. */
		defaultValue?: string;
		disabled?: boolean;
		tooltip?: string;
		class?: string;
		onchange: (value: string) => void;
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
	<AppSelect
		class="h-[var(--editor-22,22px)] min-w-0 flex-1 rounded-[var(--editor-radius,5px)] px-1.5 text-xs md:data-[size=default]:h-[var(--editor-22,22px)] [@media(pointer:coarse)]:h-11"
		value={value ?? undefined}
		{options}
		placeholder={m.video_editor_property_mixed()}
		ariaLabel={label}
		{disabled}
		onValueChange={(next) => {
			if (next !== value) onchange(next);
		}}
	/>
</ControlRow>
