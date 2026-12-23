<!--
	The picture itself, as large as the viewer allows. The thumbnail stands in until
	the original has loaded, so stepping through the library never shows a blank.
-->
<script lang="ts">
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { isAudio, isImage, isVideo, type MediaItem } from '#lib/media-presentation.ts';

	let { media }: { media: MediaItem } = $props();

	let loaded = $state(false);
	const trashed = $derived(Boolean(media.trashed_at));
	const suffix = $derived(trashed ? '?trash=1' : '');
	const thumbnail = $derived(getAuthenticatedMediaURL(`/media/${media.id}/thumb/md${suffix}`));
</script>

{#if isImage(media.mime_type)}
	{#if !loaded}
		<img
			src={thumbnail}
			alt=""
			aria-hidden="true"
			class="absolute inset-0 size-full object-contain p-4"
		/>
	{/if}
	<div class="absolute inset-0 p-4" onloadcapture={() => (loaded = true)}>
		<MediaThumbnail
			item={media}
			still={trashed ? `/media/${media.id}/thumb/md${suffix}` : media.url}
			fallbackAlt={media.original_filename}
			loading="eager"
			class="size-full object-contain"
		/>
	</div>
{:else if isVideo(media.mime_type) && !trashed}
	<!-- svelte-ignore a11y_media_has_caption -->
	<video
		src={getAuthenticatedMediaURL(media.url)}
		poster={media.poster_thumbnail_url
			? getAuthenticatedMediaURL(media.poster_thumbnail_url)
			: undefined}
		class="absolute inset-0 size-full object-contain"
		controls
		playsinline
	></video>
{:else if isAudio(media.mime_type) && !trashed}
	<div class="absolute inset-0 flex flex-col items-center justify-center gap-6 px-16">
		<ProtectedIcon icon="media-audio" class="size-12 text-muted-foreground" />
		<audio src={getAuthenticatedMediaURL(media.url)} class="w-full max-w-md" controls></audio>
	</div>
{:else}
	<MediaThumbnail
		item={media}
		still={media.poster_thumbnail_url ? `${media.poster_thumbnail_url}${suffix}` : undefined}
		fallbackAlt={media.original_filename}
		class="absolute inset-0 size-full object-contain p-4"
	/>
{/if}
