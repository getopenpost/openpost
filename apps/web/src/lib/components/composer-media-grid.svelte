<script lang="ts">
	import { flip } from 'svelte/animate';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { MediaUploadResult } from '#lib/media-upload-client.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { getAuthenticatedMediaByID } from '#lib/media-url.ts';
	import type { ComposerEditorHandoff } from './compose/editor-handoff.svelte';
	import ZoomableImage from './zoomable-image.svelte';
	import { MediaReorder } from './compose/media-reorder.svelte';
	import ComposerMediaTile from './composer-media-tile.svelte';
	import PasteUploadList from './paste-upload-list.svelte';
	import {
		ComposerSessionMediaQueue,
		type PasteMediaUploadItem
	} from '#lib/composer/media-queue.ts';

	interface Props {
		mediaIds: string[];
		postIndex: number;
		editor: Pick<ComposerEditorHandoff, 'canEditImage' | 'editingMediaId' | 'editImage'>;
		mediaCount: number;
		altTexts: Map<string, string>;
		altTextMaxLength?: number;
		captioningIds: Set<string>;
		captionFailures: Map<string, string | null>;
		editingAltMediaId?: string | null;
		pendingUploads: PasteMediaUploadItem[];
		queue: ComposerSessionMediaQueue<MediaUploadResult>;
		isVideoMedia: (mediaId: string) => boolean;
		onRemoveMedia: (mediaIndex: number) => void;
		onReorder: (mediaIds: string[]) => void;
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
		captionFailures,
		editingAltMediaId = $bindable(null),
		pendingUploads,
		queue,
		isVideoMedia,
		onRemoveMedia,
		onReorder,
		onAltText,
		onRetryCaption
	}: Props = $props();
	const reorder = new MediaReorder({
		ids: () => mediaIds,
		onReorder: (ids) => onReorder(ids),
		onGrab: () => (editingAltMediaId = null)
	});
	const hintId = $props.id();

	let selected = $state('');
	let opener: HTMLButtonElement | undefined;
	const images = $derived(mediaIds.filter((id) => !isVideoMedia(id)));
	const position = $derived(images.indexOf(selected));
	function show(id: string) {
		selected = id;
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

<svelte:window
	onpointermove={reorder.pointerMove}
	onpointerup={reorder.pointerUp}
	onpointercancel={reorder.pointerCancel}
	onblur={reorder.blur}
	onkeydowncapture={reorder.escape}
/>

{#if mediaCount > 0}
	<span class="sr-only" role="status" aria-live="polite" aria-atomic="true">
		{reorder.announcement}
	</span>
	<span id={hintId} class="sr-only">{m.interaction_reorder_hint()}</span>
	<div
		{@attach reorder.attach}
		class={[
			'relative mb-3',
			mediaCount > 1 && 'grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-2 gap-y-1',
			reorder.dragging && 'select-none [&_*]:cursor-grabbing!'
		]}
		data-testid="composer-media-strip"
	>
		{#each reorder.displayed as mediaId (mediaId)}
			{@const grabbed = reorder.grabbedId === mediaId}
			{@const lifted = grabbed && reorder.dragging}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				data-media-tile={mediaId}
				class={[
					'min-w-0 self-start rounded-lg',
					mediaCount > 1 && editingAltMediaId === mediaId && 'col-span-2',
					lifted
						? 'z-20'
						: 'transition-transform duration-200 ease-out motion-reduce:transition-none',
					grabbed && !lifted && 'ring-2 ring-ring ring-offset-2 ring-offset-background'
				]}
				style:transform={lifted
					? `translate3d(${reorder.offset.x}px, ${reorder.offset.y}px, 0)`
					: undefined}
				onpointerdown={(event) => reorder.pointerDown(event, mediaId)}
				onclickcapture={reorder.clickCapture}
				animate:flip={{ duration: prefersReducedMotion.current || lifted ? 0 : 200 }}
			>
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
					mediaIndex={mediaIds.indexOf(mediaId)}
					{mediaCount}
					{lifted}
					handle={mediaIds.length > 1
						? {
								'aria-describedby': hintId,
								'aria-pressed': grabbed,
								onkeydown: (event) => reorder.handleKey(event, mediaId),
								onblur: (event) => reorder.handleBlur(event, mediaId),
								onpointerdown: (event) => {
									event.stopPropagation();
									reorder.pointerDown(event, mediaId, true);
								}
							}
						: undefined}
					{altTexts}
					{altTextMaxLength}
					{captioningIds}
					{captionFailures}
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
			</div>
		{/each}
		<PasteUploadList uploads={pendingUploads} {mediaCount} {queue} />
	</div>

	<Dialog.Root
		open={position >= 0}
		onOpenChange={(open) => {
			if (!open) show('');
		}}
	>
		<Dialog.Content
			class="gap-2 p-3 sm:max-h-[calc(100dvh-2rem)] sm:max-w-[min(90vw,70rem)]"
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
				{#key selected}
					<ZoomableImage
						src={getAuthenticatedMediaByID(selected)}
						alt={altTexts.get(selected) ?? ''}
					/>
				{/key}
				{#if images.length > 1}
					<div class="flex items-center justify-center gap-3">
						<Button
							size="icon"
							variant="ghost"
							aria-label={m.media_previous_item()}
							onclick={() => step(-1)}
						>
							<ThemeIcon role="chevron-left" />
						</Button>
						<span class="text-sm tabular-nums" aria-live="polite">
							{position + 1} / {images.length}
						</span>
						<Button
							size="icon"
							variant="ghost"
							aria-label={m.media_next_item()}
							onclick={() => step(1)}
						>
							<ThemeIcon role="chevron-right" />
						</Button>
					</div>
				{/if}
			{/if}
		</Dialog.Content>
	</Dialog.Root>
{/if}
