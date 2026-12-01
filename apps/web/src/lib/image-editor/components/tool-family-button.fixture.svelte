<script lang="ts">
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import ToolFamilyButton from './tool-family-button.svelte';

	let { onselect }: { onselect: (tool: string) => void } = $props();
	let active = $state(false);
</script>

<ToolFamilyButton
	label="Brush"
	{active}
	onclick={() => {
		active = true;
		onselect('brush');
	}}
>
	{#snippet icon()}B{/snippet}
	{#snippet menu()}
		<DropdownMenu.Item onSelect={() => onselect('pencil')}>Pencil</DropdownMenu.Item>
	{/snippet}
</ToolFamilyButton>
