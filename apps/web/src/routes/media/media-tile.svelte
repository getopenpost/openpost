<!--
	One picture on the Media wall. The picture opens the viewer (or toggles
	selection); its name and facts appear on hover and keyboard focus. "…" and
	right-click open the same actions, and Shift+F10 opens them from the keyboard.
	Touch opens the viewer, which holds every action.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { Button } from '@openpost/ui/components/button';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import ProgressMeter from '#lib/components/progress-meter.svelte';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { mediaThumbSizeForCSS, mediaThumbTierURL } from '#lib/media-thumbnail.ts';
	import {
		formatSize,
		formatVideoDuration,
		isAudio,
		isImage,
		isVideo,
		type MediaItem
	} from '#lib/media-presentation.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { cn } from '#lib/utils.ts';
	import { wallRatio } from './wall-ratio.ts';

	let {
		media,
		trash,
		selecting,
		selected,
		canEdit,
		entries,
		previewFile,
		formatDate,
		onOpen,
		onSelect,
		onFavorite,
		onRestore,
		onRetry
	}: {
		media: MediaItem;
		trash: boolean;
		selecting: boolean;
		selected: boolean;
		canEdit: boolean;
		entries: ObjectMenuEntry[];
		/** Local preview of a file just uploaded, until its stored picture loads. */
		previewFile?: File;
		formatDate: (value: string) => string;
		onOpen: (media: MediaItem) => void;
		onSelect: (media: MediaItem, range: boolean) => void;
		onFavorite: (media: MediaItem) => void;
		onRestore: (media: MediaItem) => void;
		onRetry: (media: MediaItem) => void;
	} = $props();

	let menuOpen = $state(false);
	let placeholder = $state('');
	let missing = $state(false);

	// The upload queue can finish before the stored thumbnail arrives.
	function releasePreview() {
		if (placeholder) URL.revokeObjectURL(placeholder);
		placeholder = '';
	}
	onMount(() => {
		if (previewFile) placeholder = URL.createObjectURL(previewFile);
		return releasePreview;
	});
	const name = $derived(media.original_filename || media.alt_text || m.media_library_title());
	const showMenu = $derived(!selecting && entries.length > 0);
	const pictured = $derived(isVideo(media.mime_type) || isImage(media.mime_type));
	const length = $derived(
		(isVideo(media.mime_type) || isAudio(media.mime_type)) && media.duration_ms > 0
			? formatVideoDuration(media.duration_ms)
			: ''
	);
	const tileThumbSize = mediaThumbSizeForCSS(200, { maxTier: 'md' });
	/** Medium thumbnails are 400px. A light original is sharper and costs about the same. */
	const lightOriginal = $derived(
		media.size <= 100 * 1024 &&
			media.width <= 2400 &&
			['image/jpeg', 'image/png', 'image/webp'].includes(media.mime_type)
	);
	const still = $derived.by(() => {
		if (trash) {
			if (isImage(media.mime_type)) return mediaThumbTierURL(media.id, tileThumbSize, { trash });
			return media.poster_thumbnail_url ? `${media.poster_thumbnail_url}?trash=1` : undefined;
		}
		if (!isImage(media.mime_type)) return undefined;
		return mediaThumbTierURL(media.id, lightOriginal ? 'original' : tileThumbSize);
	});
	const processing = $derived(
		isVideo(media.mime_type) &&
			(media.processing_status === 'processing' || media.analysis_status === 'pending')
	);
	const failed = $derived(
		media.processing_status === 'failed' ||
			(isVideo(media.mime_type) && media.analysis_status === 'failed')
	);
	/** Without a picture, or on its way out, the name is what identifies a tile. */
	const alwaysNamed = $derived(trash || !pictured || missing);
	const round =
		'rounded-full bg-background/90 text-foreground shadow-sm hover:bg-background data-[state=open]:bg-background';
	const onHover =
		'opacity-0 group-hover/tile:opacity-100 group-has-focus-visible/tile:opacity-100 [@media(pointer:coarse)]:hidden';

	function activate(event: MouseEvent): void {
		if (canEdit && (selecting || event.shiftKey || event.metaKey || event.ctrlKey)) {
			onSelect(media, event.shiftKey);
			return;
		}
		onOpen(media);
	}

	function openMenuFromKeyboard(event: KeyboardEvent): void {
		if (!showMenu) return;
		if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
		event.preventDefault();
		menuOpen = true;
	}
</script>

<ContextMenu.Root>
	<ContextMenu.Trigger disabled={!showMenu}>
		{#snippet child({ props })}
			<article
				{...props}
				data-library-kind="asset"
				data-selected={selected || undefined}
				class={cn(
					'wall-tile group/tile relative overflow-hidden rounded-lg bg-muted bg-cover bg-center',
					'has-[.tile-open:focus-visible]:outline-2 has-[.tile-open:focus-visible]:outline-offset-2 has-[.tile-open:focus-visible]:outline-ring',
					selected && 'ring-3 ring-primary ring-offset-2 ring-offset-background'
				)}
				style:--ratio={pictured ? wallRatio(media.width, media.height) : 1}
				style:background-image={placeholder ? `url("${placeholder}")` : undefined}
				onkeydown={openMenuFromKeyboard}
				onloadcapture={releasePreview}
			>
				{#if pictured}
					<MediaThumbnail
						item={media}
						{still}
						fallbackAlt={name}
						onMissing={() => {
							missing = true;
							releasePreview();
						}}
						class={cn('size-full object-cover', trash && 'opacity-75')}
					>
						{#snippet noStill()}
							{#if !trash && !missing && isVideo(media.mime_type) && media.processing_status === 'ready'}
								<video
									src={getAuthenticatedMediaURL(media.url)}
									class="size-full object-cover"
									muted
									playsinline
									preload="metadata"
									onerror={() => (missing = true)}
								></video>
							{:else}
								<div class="flex size-full items-center justify-center text-muted-foreground">
									<ThemeIcon role={trash ? 'delete' : 'video'} class="size-8" />
								</div>
							{/if}
						{/snippet}
					</MediaThumbnail>
				{:else}
					<div class="flex size-full items-center justify-center">
						<ProtectedIcon
							icon={isAudio(media.mime_type) ? 'media-audio' : 'media-image'}
							class="size-10 text-muted-foreground/50"
						/>
					</div>
				{/if}

				<button
					type="button"
					class="tile-open absolute inset-0 z-[1] outline-none"
					onclick={activate}
					aria-label={selecting
						? selected
							? m.media_deselect_item({ name })
							: m.media_select_item({ name })
						: m.media_open_details({ name })}
					aria-pressed={selecting ? selected : undefined}
				></button>

				{#if processing && !trash}
					<div
						class="absolute inset-x-2 bottom-2 z-[2] space-y-1.5 rounded-lg bg-background/90 p-2 text-xs font-medium shadow-sm"
						aria-live="polite"
					>
						<p>
							{m.media_video_processing({ percent: Math.max(0, media.processing_progress ?? 0) })}
						</p>
						<ProgressMeter fraction={(media.processing_progress ?? 0) / 100} label={name} />
					</div>
				{:else if failed && !trash}
					<div
						class="absolute inset-x-2 bottom-2 z-[2] rounded-lg bg-background/95 p-2 text-xs shadow-sm"
					>
						<p class="line-clamp-2 font-medium wrap-anywhere text-destructive">
							{isVideo(media.mime_type)
								? media.analysis_error || m.media_video_processing_failed()
								: m.media_processing_failed()}
						</p>
						{#if canEdit && !trash && !selecting && isVideo(media.mime_type)}
							<Button
								variant="outline"
								size="sm"
								class="relative z-10 mt-2"
								onclick={() => onRetry(media)}
							>
								{m.common_retry()}
							</Button>
						{/if}
					</div>
				{:else}
					{#if length && !alwaysNamed}
						<span
							class="pointer-events-none absolute end-2 bottom-2 z-[2] rounded-md bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums group-hover/tile:opacity-0 group-has-focus-visible/tile:opacity-0 [@media(pointer:coarse)]:opacity-100!"
						>
							<span class="sr-only">{m.common_duration()}</span>{length}
						</span>
					{/if}
					<div
						class={cn(
							'tile-caption pointer-events-none absolute inset-x-0 bottom-0 z-[2] px-3 pt-8 pb-2.5 text-white',
							!alwaysNamed && onHover
						)}
					>
						<p class="truncate text-sm font-medium"><bdi>{name}</bdi></p>
						<p class="line-clamp-2 text-xs text-white/85">
							{#if trash}
								{m.media_trash_purge_date({
									date: formatDate(media.purge_after || media.trashed_at || media.created_at)
								})}
							{:else}
								{#if length}<bdi>{length}</bdi> ·&nbsp;{/if}<bdi>{formatSize(media.size)}</bdi> ·
								<bdi>{formatDate(media.created_at)}</bdi>
							{/if}
						</p>
						{#if trash && canEdit && !selecting}
							<Button
								class="pointer-events-auto mt-2 bg-background text-foreground hover:bg-background/90"
								variant="secondary"
								size="sm"
								aria-label={m.media_restore_named({ name })}
								onclick={() => onRestore(media)}
							>
								{m.common_restore()}
							</Button>
						{/if}
					</div>
				{/if}

				{#if canEdit}
					<button
						type="button"
						class={cn(
							'absolute start-0 top-0 z-10 flex size-10 items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [@media(pointer:coarse)]:size-11',
							!selecting && !selected && onHover
						)}
						aria-label={selected ? m.media_deselect_item({ name }) : m.media_select_item({ name })}
						aria-pressed={selected}
						onclick={(event) => onSelect(media, event.shiftKey)}
					>
						<span
							class={cn(
								'flex size-5 items-center justify-center rounded-md shadow-sm',
								selected
									? 'bg-primary text-primary-foreground'
									: 'bg-background/90 ring-1 ring-foreground/25'
							)}
							aria-hidden="true"
						>
							{#if selected}<ThemeIcon role="check" class="size-3.5" />{/if}
						</span>
					</button>
				{/if}

				{#if !selecting && !trash}
					<div class="absolute end-1.5 top-1.5 z-10 flex gap-1">
						{#if showMenu}
							<ObjectActionsMenu
								label={m.common_actions_for({ name })}
								{entries}
								bind:open={menuOpen}
								class={cn(round, onHover, 'data-[state=open]:opacity-100')}
							/>
						{/if}
						{#if canEdit}
							<Button
								variant="ghost"
								size="icon-sm"
								class={cn(round, !media.is_favorite && onHover)}
								aria-label={media.is_favorite
									? m.media_unfavorite_named({ name })
									: m.common_favorite({ name })}
								aria-pressed={media.is_favorite}
								onclick={() => onFavorite(media)}
							>
								<ThemeIcon
									role="favorite"
									class={media.is_favorite ? 'fill-primary text-primary' : ''}
								/>
							</Button>
						{/if}
					</div>
				{/if}
			</article>
		{/snippet}
	</ContextMenu.Trigger>
	{#if showMenu}
		<ContextMenu.Content class="min-w-52">
			<ObjectMenuEntries kind="context" {entries} />
		</ContextMenu.Content>
	{/if}
</ContextMenu.Root>

<style>
	.tile-caption {
		background: linear-gradient(to top, rgb(0 0 0 / 0.78), rgb(0 0 0 / 0.5) 60%, transparent);
	}
</style>
