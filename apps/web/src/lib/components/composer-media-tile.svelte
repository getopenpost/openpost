<script lang="ts">
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { getAuthenticatedMediaByID, getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import ComposerMediaActions from './composer-media-actions.svelte';

	interface Props {
		mediaId: string;
		mediaIndex: number;
		mediaCount: number;
		/** The tile is following the pointer. */
		lifted?: boolean;
		/** Present when the tile can change places. */
		handle?: HTMLButtonAttributes;
		altTexts: Map<string, string>;
		altTextMaxLength?: number;
		captioningIds: Set<string>;
		captionFailures: Map<string, string | null>;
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
		lifted = false,
		handle,
		altTexts,
		altTextMaxLength,
		captioningIds,
		captionFailures,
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
	class={[
		'group/tile relative min-w-0 rounded-lg focus-visible:outline-ring',
		mediaCount === 1 && 'w-fit max-w-full'
	]}
>
	{#if missing}
		<div
			class="{mediaCount === 1
				? 'aspect-video min-w-64'
				: 'aspect-square'} flex w-full items-center justify-center rounded-lg bg-muted"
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
				'flex cursor-zoom-in items-center justify-center overflow-hidden rounded-lg bg-muted transition-shadow duration-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
				mediaCount > 1 && ['w-full', editing ? 'aspect-[2/1]' : 'aspect-square'],
				lifted && 'shadow-lg'
			]}
			aria-label={m.compose_image_preview()}
			onclick={(event) => onPreview(event.currentTarget)}
		>
			<img
				src={showingThumbnail ? thumbURL : originalURL}
				alt={altTexts.get(mediaId) || ''}
				draggable="false"
				class={mediaCount === 1
					? 'h-auto max-h-[min(44dvh,24rem)] max-w-full object-contain'
					: 'size-full object-contain'}
				onerror={handleImageError}
			/>
		</button>
	{/if}
	{#if handle && !missing}
		<button
			type="button"
			class="group/handle absolute start-0 top-0 z-10 flex size-10 cursor-grab touch-none items-center justify-center opacity-0 transition-opacity duration-150 group-hover/tile:opacity-100 focus-visible:opacity-100 focus-visible:outline-none aria-pressed:opacity-100 [@media(pointer:coarse)]:size-11 [@media(pointer:coarse)]:opacity-100"
			aria-label={`${m.media_position({ index: mediaIndex + 1, total: mediaCount })}. ${m.common_drag_to_reorder()}`}
			data-media-handle
			{...handle}
		>
			<span
				class="flex size-7 items-center justify-center rounded-md bg-black/60 text-white group-focus-visible/handle:ring-2 group-focus-visible/handle:ring-white"
			>
				<ThemeIcon role="drag" class="size-4" />
			</span>
		</button>
	{/if}
	<ComposerMediaActions
		{mediaId}
		{altTexts}
		{altTextMaxLength}
		{captioningIds}
		{captionFailures}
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
