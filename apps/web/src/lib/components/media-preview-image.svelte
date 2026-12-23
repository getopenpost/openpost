<script lang="ts">
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';

	let {
		mediaId,
		alt,
		thumbnailSize = 'md',
		class: className = '',
		onMissing
	}: {
		mediaId: string;
		alt: string;
		thumbnailSize?: 'sm' | 'md' | 'original';
		class?: string;
		onMissing?: () => void;
	} = $props();
	let originalAttemptedFor = $state('');
	let missingFor = $state('');

	const imageURL = $derived(
		thumbnailSize === 'original'
			? getAuthenticatedMediaURL(`/media/${mediaId}`)
			: getAuthenticatedMediaURL(`/media/${mediaId}/thumb/${thumbnailSize}`)
	);
	const originalURL = $derived(getAuthenticatedMediaURL(`/media/${mediaId}`));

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
	<img src={imageURL} {alt} class={className} onerror={useOriginal} />
{/if}
