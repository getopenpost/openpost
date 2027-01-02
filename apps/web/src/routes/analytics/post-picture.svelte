<script lang="ts">
	import type { TimelinePost } from '#lib/analytics-chart.ts';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { mediaThumbSizeForCSS, type MediaThumbSize } from '#lib/media-thumbnail.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';

	/** The picture a post went out with, or nothing when it had none. */
	let {
		post,
		class: className = 'size-10',
		thumbnailSize = mediaThumbSizeForCSS(56)
	}: { post?: TimelinePost; class?: string; thumbnailSize?: MediaThumbSize } = $props();
	let missing = $state('');
	const id = $derived(post?.media_id && post.media_id !== missing ? post.media_id : '');

	/** A second failure can arrive late and find the picture already left out. */
	function leaveOut() {
		if (id) missing = id;
	}
</script>

{#if id}
	<span
		class={['block shrink-0 overflow-hidden rounded-md bg-muted/60', className]}
		aria-hidden="true"
	>
		{#if post?.media_type === 'video'}
			<img
				src={getAuthenticatedMediaURL(`/media/${id}/poster`)}
				alt=""
				loading="lazy"
				decoding="async"
				class="size-full object-cover"
				onerror={leaveOut}
			/>
		{:else}
			<MediaPreviewImage
				mediaId={id}
				alt=""
				{thumbnailSize}
				class="size-full object-cover"
				onMissing={leaveOut}
			/>
		{/if}
	</span>
{/if}
