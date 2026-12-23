<script lang="ts">
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { publicationPreviewMedia } from '#lib/publication-preview.ts';
	import type { Publication } from './post-item.ts';

	let { publication, class: className = 'size-10' }: { publication: Publication; class?: string } =
		$props();

	const media = $derived(publicationPreviewMedia(publication));
	let missing = $state('');
</script>

{#if media && missing !== media.id}
	<span
		class={['block shrink-0 overflow-hidden rounded-md bg-muted/60', className]}
		aria-hidden="true"
	>
		{#if media.poster_thumbnail_url}
			<img
				src={getAuthenticatedMediaURL(media.poster_thumbnail_url)}
				alt=""
				loading="lazy"
				class="size-full object-cover"
				onerror={() => (missing = media.id)}
			/>
		{:else}
			<MediaPreviewImage
				mediaId={media.id}
				alt=""
				class="size-full object-cover"
				onMissing={() => (missing = media.id)}
			/>
		{/if}
	</span>
{/if}
