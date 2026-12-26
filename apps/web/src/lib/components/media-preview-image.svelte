<script lang="ts">
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { mediaThumbTierURL, type MediaThumbSize } from '#lib/media-thumbnail.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';

	let {
		mediaId,
		alt,
		thumbnailSize = 'md',
		loading = 'lazy',
		decoding = 'async',
		class: className = '',
		onMissing
	}: {
		mediaId: string;
		alt: string;
		thumbnailSize?: MediaThumbSize;
		loading?: 'lazy' | 'eager';
		decoding?: 'async' | 'sync' | 'auto';
		class?: string;
		onMissing?: () => void;
	} = $props();
	let originalAttemptedFor = $state('');
	let missingFor = $state('');

	const imageURL = $derived(getAuthenticatedMediaURL(mediaThumbTierURL(mediaId, thumbnailSize)));
	const originalURL = $derived(getAuthenticatedMediaURL(mediaThumbTierURL(mediaId, 'original')));

	function useOriginal(event: Event) {
		const image = event.currentTarget;
		if (!(image instanceof HTMLImageElement)) return;
		if (originalAttemptedFor !== mediaId && image.src.includes('/thumb/')) {
			originalAttemptedFor = mediaId;
			image.src = originalURL;
			return;
		}
		missingFor = mediaId;
		onMissing?.();
	}
</script>

{#if missingFor === mediaId}
	<span
		class={[className, 'inline-grid place-items-center bg-muted text-muted-foreground']}
		role={alt ? 'img' : undefined}
		aria-label={alt || undefined}
	>
		<ProtectedIcon icon="media-image" class="size-4 max-w-1/2" />
	</span>
{:else}
	<img src={imageURL} {alt} class={className} {loading} {decoding} onerror={useOriginal} />
{/if}
