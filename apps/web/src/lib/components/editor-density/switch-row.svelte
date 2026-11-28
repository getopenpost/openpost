<script lang="ts">
	/** Boolean control row: label left, switch at the right edge. One change is one commit. */
	import ControlRow from './control-row.svelte';
	import Switch from './switch.svelte';

	let {
		label,
		checked,
		disabled = false,
		tooltip,
		class: className = '',
		onchange
	}: {
		label: string;
		/** Null when a multi-selection is mixed. */
		checked: boolean | null;
		disabled?: boolean;
		tooltip?: string;
		class?: string;
		onchange: (checked: boolean) => void;
	} = $props();
</script>

<ControlRow {label} {tooltip} {disabled} affordances={false} class={className}>
	<span class="flex-1"></span>
	<Switch {label} {checked} {disabled} {onchange} />
</ControlRow>
