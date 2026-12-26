<script lang="ts">
	import EmptyState from '@openpost/web/lib/components/empty-state.svelte';

	let picker: HTMLInputElement;
	let names = $state<string[]>([]);

	const take = (files?: FileList | null) => (names = [...(files ?? [])].map(({ name }) => name));
</script>

<div
	role="group"
	aria-label="Pictures"
	ondragover={(event) => event.preventDefault()}
	ondrop={(event) => {
		event.preventDefault();
		take(event.dataTransfer?.files);
	}}
>
	<EmptyState
		themeIconRole="image-add"
		title={names.length ? names.join(', ') : 'Drop pictures here'}
		headingLevel={3}
		variant="dashed"
		size="sm"
		actionLabel="Choose files"
		onAction={() => picker.click()}
	/>
</div>
<input
	bind:this={picker}
	type="file"
	accept="image/*"
	multiple
	hidden
	onchange={() => take(picker.files)}
/>
