<script lang="ts">
	import type { MediaUploadResult } from '#lib/media-upload-client.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { getAuthenticatedMediaByID } from '#lib/media-url.ts';
	import type { ComposerEditorHandoff } from './compose/editor-handoff.svelte';
	import ComposerMediaTile from './composer-media-tile.svelte';
	import PasteUploadList from './paste-upload-list.svelte';
	import {
		ComposerSessionMediaQueue,
		type PasteMediaUploadItem
	} from '#lib/composer/media-queue.ts';

	interface Props {
		mediaIds: string[];
		postIndex: number;
		editor: ComposerEditorHandoff;
		mediaCount: number;
		altTexts: Map<string, string>;
		altTextMaxLength?: number;
		captioningIds: Set<string>;
		failedCaptionIds: Set<string>;
		editingAltMediaId?: string | null;
		pendingUploads: PasteMediaUploadItem[];
		queue: ComposerSessionMediaQueue<MediaUploadResult>;
		isVideoMedia: (mediaId: string) => boolean;
		onRemoveMedia: (mediaIndex: number) => void;
		onAltText: (mediaId: string, alt: string) => void;
		onRetryCaption: (mediaId: string) => void;
	}

	let {
		mediaIds,
		postIndex,
		editor,
		mediaCount,
		altTexts,
		altTextMaxLength,
		captioningIds,
		failedCaptionIds,
		editingAltMediaId = $bindable(null),
		pendingUploads,
		queue,
		isVideoMedia,
		onRemoveMedia,
		onAltText,
		onRetryCaption
	}: Props = $props();

	let selected = $state('');
	let opener: HTMLButtonElement | undefined;
	let zoomed = $state(false);
	const images = $derived(mediaIds.filter((id) => !isVideoMedia(id)));
	const position = $derived(images.indexOf(selected));
	function show(id: string) {
		selected = id;
		zoomed = false;
	}
	function step(delta: number) {
		show(images[(position + delta + images.length) % images.length]);
	}
	function handleKey(event: KeyboardEvent) {
		if (images.length < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
		event.preventDefault();
		const rtl =
			event.currentTarget instanceof HTMLElement &&
			getComputedStyle(event.currentTarget).direction === 'rtl';
		step((event.key === 'ArrowRight') !== rtl ? 1 : -1);
	}
</script>

{#if mediaCount > 0}
	<div class="mb-3 {mediaCount === 1 ? '' : 'grid grid-cols-2 gap-1.5'}">
		{#each mediaIds as mediaId, mi (mediaId)}
			<ComposerMediaTile
				{mediaId}
				onPreview={(button) => {
					opener = button;
					show(mediaId);
				}}
				onEdit={editor.canEditImage(mediaId)
					? () => editor.editImage(postIndex, mediaId)
					: undefined}
				editBusy={editor.editingMediaId === mediaId}
				mediaIndex={mi}
				{mediaCount}
				isFirstOfThree={mediaCount === 3 && mi === 0}
				{altTexts}
				{altTextMaxLength}
				{captioningIds}
				{failedCaptionIds}
				editing={editingAltMediaId === mediaId}
				{isVideoMedia}
				{onRemoveMedia}
				{onAltText}
				{onRetryCaption}
				onToggleAlt={() => {
					editingAltMediaId = editingAltMediaId === mediaId ? null : mediaId;
				}}
				onDoneAlt={() => (editingAltMediaId = null)}
			/>
		{/each}
		<PasteUploadList uploads={pendingUploads} {mediaCount} baseCount={mediaIds.length} {queue} />
	</div>

	<Dialog.Root
		open={position >= 0}
		onOpenChange={(open) => {
			if (!open) show('');
		}}
	>
		<Dialog.Content
			class="gap-2 p-3 sm:max-w-[min(90vw,70rem)]"
			onkeydown={handleKey}
			onCloseAutoFocus={(event) => {
				if (!opener?.isConnected) return;
				event.preventDefault();
				opener.focus({ preventScroll: true });
				opener = undefined;
			}}
		>
			<Dialog.Header class="flex min-h-8 justify-center">
				<Dialog.Title class="pe-10 text-sm">{m.compose_image_preview()}</Dialog.Title>
			</Dialog.Header>
			{#if position >= 0}
				<div class="max-h-[70dvh] overflow-auto rounded-md bg-muted/30">
					<button
						type="button"
						class={zoomed
							? 'block w-max min-w-full cursor-zoom-out'
							: 'block w-full cursor-zoom-in'}
						aria-label={zoomed ? m.common_zoom_out() : m.common_zoom_in()}
						onclick={() => (zoomed = !zoomed)}
					>
						<img
							src={getAuthenticatedMediaByID(selected)}
							alt={altTexts.get(selected) ?? ''}
							class={zoomed
								? 'mx-auto max-w-none'
								: 'mx-auto max-h-[70dvh] max-w-full object-contain'}
						/>
					</button>
				</div>
				{#if images.length > 1}
					<div class="flex items-center justify-center gap-3">
						<Button
							size="icon"
							variant="ghost"
							aria-label={m.media_previous_item()}
							onclick={() => step(-1)}><ThemeIcon role="chevron-left" /></Button
						>
						<span class="text-sm tabular-nums" aria-live="polite"
							>{position + 1} / {images.length}</span
						>
						<Button
							size="icon"
							variant="ghost"
							aria-label={m.media_next_item()}
							onclick={() => step(1)}><ThemeIcon role="chevron-right" /></Button
						>
					</div>
				{/if}
			{/if}
		</Dialog.Content>
	</Dialog.Root>
{/if}
