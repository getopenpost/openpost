<script lang="ts">
	import FileUploadButton from '@openpost/web/lib/components/file-upload-button.svelte';

	const onfile = () => {};
</script>

<FileUploadButton label="Uploading…" accept="image/*" busy {onfile} />
<FileUploadButton label="Upload logo" accept="image/*" disabled {onfile} />
