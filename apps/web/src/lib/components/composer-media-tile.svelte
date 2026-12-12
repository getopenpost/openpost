<script lang="ts">
	import { getAuthenticatedMediaByID, getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import ComposerMediaActions from './composer-media-actions.svelte';

	interface Props {
		mediaId: string;
		mediaIndex: number;
		mediaCount: number;
		isFirstOfThree: boolean;
		altTexts: Map<string, string>;
		altTextMaxLength?: number;
		captioningIds: Set<string>;
		failedCaptionIds: Set<string>;
		editing: boolean;
		onPreview: (button: HTMLButtonElement) => void;
		onEdit?: () => void;
		editBusy: boolean;
		isVideoMedia: (mediaId: string) => boolean;
		onRemoveMedia: (mediaIndex: number) => void;
		onAltText: (mediaId: string, alt: string) => void;
		onToggleAlt: () => void;
		onRetryCaption: (mediaId: string) => void;
		onDoneAlt: () => void;
	}

	let {
		mediaId,
		mediaIndex,
		mediaCount,
		isFirstOfThree,
		altTexts,
		altTextMaxLength,
		captioningIds,
		failedCaptionIds,
		editing,
		onPreview,
		onEdit,
		editBusy,
		isVideoMedia,
		onRemoveMedia,
		onAltText,
		onToggleAlt,
		onRetryCaption,
		onDoneAlt
	}: Props = $props();

	const originalURL = $derived(getAuthenticatedMediaByID(mediaId));
	const thumbURL = $derived(getAuthenticatedMediaURL(`/media/${mediaId}/thumb/md`));
	const posterURL = $derived(getAuthenticatedMediaURL(`/media/${mediaId}/poster`));
	// The composer tile is large, so the 400px thumbnail tier blurs once the
	// image is stretched across the editor column. Show the authored original
	// and keep the thumbnail only as a fallback for originals that fail.
	let showingThumbnail = $state(false);
	let missing = $state(false);

	function handleImageError(): void {
		if (!showingThumbnail) {
			showingThumbnail = true;
			return;
		}
		missing = true;
	}
</script>

<div
	tabindex="-1"
	data-composer-media-id={mediaId}
	class="relative min-w-0 self-start rounded-lg focus-visible:outline-ring {isFirstOfThree
		? 'col-span-2'
		: ''}"
>
	{#if missing}
		<div
			class="{mediaCount === 1
				? 'aspect-video'
				: 'aspect-square'} flex w-full items-center justify-center bg-muted"
			role="presentation"
		>
			<ThemeIcon role="image" class="size-8 text-muted-foreground/40" />
		</div>
	{:else if isVideoMedia(mediaId)}
		<video
			src={originalURL}
			poster={posterURL}
			class="{mediaCount === 1
				? 'aspect-video'
				: 'aspect-square'} w-full rounded-lg bg-muted/40 object-contain"
			controls
			muted
			playsinline
			preload="metadata"
			onerror={() => (missing = true)}
		></video>
	{:else}
		<button
			type="button"
			class={[
				'flex w-full cursor-zoom-in items-center justify-center overflow-hidden rounded-lg bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
				mediaCount > 1 && (isFirstOfThree ? 'aspect-[2/1]' : 'aspect-square')
			]}
			aria-label={m.compose_image_preview()}
			onclick={(event) => onPreview(event.currentTarget)}
		>
			<img
				src={showingThumbnail ? thumbURL : originalURL}
				alt={altTexts.get(mediaId) || ''}
				class={mediaCount === 1
					? 'h-auto max-h-[min(48dvh,28rem)] max-w-full object-contain'
					: 'size-full object-contain'}
				onerror={handleImageError}
			/>
		</button>
	{/if}
	<ComposerMediaActions
		{mediaId}
		{altTexts}
		{altTextMaxLength}
		{captioningIds}
		{failedCaptionIds}
		{editing}
		{editBusy}
		onEdit={missing ? undefined : onEdit}
		{onAltText}
		{onToggleAlt}
		{onRetryCaption}
		{onDoneAlt}
		onRemove={() => onRemoveMedia(mediaIndex)}
	/>
</div>
