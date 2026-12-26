<script lang="ts">
	import FileUploadButton from '@openpost/web/lib/components/file-upload-button.svelte';

	let name = $state('');
</script>

<div class="flex min-w-0 flex-wrap items-center justify-center gap-3">
	<FileUploadButton
		label={name ? 'Replace logo' : 'Upload logo'}
		accept="image/png,image/jpeg,image/webp"
		onfile={(file) => (name = file.name)}
	/>
	{#if name}<p class="min-w-0 truncate text-sm text-muted-foreground">{name}</p>{/if}
</div>
