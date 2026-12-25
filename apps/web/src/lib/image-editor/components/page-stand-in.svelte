<script lang="ts">
	import type { ImageEditorLastPreview } from '../preview-queue';

	/** A page's last preview, shown in its place until the canvas has drawn the page itself. */
	let { preview }: { preview: ImageEditorLastPreview } = $props();
	const source = $derived('url' in preview ? preview.url : URL.createObjectURL(preview.blob));

	$effect(() => {
		const url = source;
		return () => URL.revokeObjectURL(url);
	});
</script>

<img
	src={source}
	alt=""
	draggable={false}
	class="pointer-events-none absolute inset-0 z-1 size-full"
	data-testid="image-editor-page-stand-in"
/>
