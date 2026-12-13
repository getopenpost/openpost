<!--
	One Media Library grid tile. The preview opens details (or toggles selection),
	"…" and right-click open the same actions, and Shift+F10 opens them from the
	keyboard. Keyboard focus rings the whole card.
-->
<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { Button } from '@openpost/ui/components/button';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import {
		formatSize,
		isAudio,
		isImage,
		isVideo,
		type MediaItem
	} from '#lib/media-presentation.ts';
	import type { MediaTag } from '#lib/media-tags.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { cn } from '#lib/utils.ts';

	let {
		media,
		tags,
		trash,
		selecting,
		selected,
		canEdit,
		entries,
		formatDate,
		onOpen,
		onSelect,
		onFavorite,
		onRestore,
		onRetry,
		onFilterTag
	}: {
		media: MediaItem;
		tags: MediaTag[];
		trash: boolean;
		selecting: boolean;
		selected: boolean;
		canEdit: boolean;
		entries: ObjectMenuEntry[];
		formatDate: (value: string) => string;
		onOpen: (media: MediaItem) => void;
		onSelect: (media: MediaItem, range: boolean) => void;
		onFavorite: (media: MediaItem) => void;
		onRestore: (media: MediaItem) => void;
		onRetry: (media: MediaItem) => void;
		onFilterTag?: (tagID: string) => void;
	} = $props();

	let menuOpen = $state(false);
	const name = $derived(media.original_filename || media.alt_text || m.media_library_title());
	const tileTags = $derived(media.tags.flatMap((id) => tags.find((tag) => tag.id === id) ?? []));
	const showMenu = $derived(!selecting && entries.length > 0);
	const processing = $derived(
		isVideo(media.mime_type) &&
			(media.processing_status === 'processing' || media.analysis_status === 'pending')
	);
	const failed = $derived(
		media.processing_status === 'failed' ||
			(isVideo(media.mime_type) && media.analysis_status === 'failed')
	);

	function activate(event: MouseEvent): void {
		if (selecting || event.shiftKey || event.metaKey || event.ctrlKey) {
			if (canEdit && !trash) {
				onSelect(media, event.shiftKey);
				return;
			}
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
					'group/tile relative flex flex-col rounded-xl border bg-card transition-colors hover:border-foreground/20 has-focus-visible:ring-2 has-focus-visible:ring-ring',
					selected && 'border-primary ring-2 ring-primary'
				)}
				onkeydown={openMenuFromKeyboard}
			>
				<div class="relative aspect-square overflow-hidden rounded-t-xl bg-muted/30">
					{#if isVideo(media.mime_type) || isImage(media.mime_type)}
						<MediaThumbnail
							item={media}
							still={isImage(media.mime_type)
								? `/media/${media.id}/thumb/md${trash ? '?trash=1' : ''}`
								: trash && media.poster_thumbnail_url
									? `${media.poster_thumbnail_url}?trash=1`
									: undefined}
							fallbackAlt={name}
							class={cn('size-full object-cover', trash && 'opacity-75')}
						>
							{#snippet noStill()}
								{#if !trash && isVideo(media.mime_type) && media.processing_status === 'ready'}
									<video
										src={getAuthenticatedMediaURL(media.url)}
										class="size-full object-cover"
										muted
										playsinline
										preload="metadata"
									></video>
								{:else if trash}
									<div
										class="flex size-full flex-col items-center justify-center gap-2 text-muted-foreground"
									>
										<ThemeIcon role="delete" class="size-8" />
									</div>
								{/if}
							{/snippet}
						</MediaThumbnail>
						{#if isVideo(media.mime_type)}
							<span
								class="pointer-events-none absolute start-2 bottom-2 flex size-7 items-center justify-center rounded-full bg-background/85"
								aria-hidden="true"
							>
								<ThemeIcon role="video" class="size-4 text-foreground" />
							</span>
						{/if}
					{:else if isAudio(media.mime_type)}
						<div class="flex size-full items-center justify-center">
							<ProtectedIcon icon="media-audio" class="size-10 text-muted-foreground/50" />
						</div>
					{:else}
						<div class="flex size-full items-center justify-center">
							<ThemeIcon role="image" class="size-10 text-muted-foreground/40" />
						</div>
					{/if}

					<button
						type="button"
						class="absolute inset-0 z-[1] outline-none"
						onclick={activate}
						aria-label={selecting
							? selected
								? m.media_deselect_item({ name })
								: m.media_select_item({ name })
							: m.media_open_details({ name })}
						aria-pressed={selecting ? selected : undefined}
					></button>

					{#if processing}
						<div
							class="absolute inset-x-2 bottom-2 z-[2] space-y-1 rounded-lg bg-background/90 px-2 py-2 shadow-sm"
							aria-live="polite"
						>
							<div class="flex items-center gap-2 text-xs font-medium">
								<ProtectedIcon
									icon="loading"
									class="size-3.5 animate-spin motion-reduce:animate-none"
								/>
								{m.media_video_processing({ percent: Math.max(0, media.processing_progress ?? 0) })}
							</div>
							<div
								class="h-1.5 overflow-hidden rounded-full bg-muted"
								role="progressbar"
								aria-label={name}
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={Math.max(0, media.processing_progress ?? 0)}
							>
								<div
									class="h-full rounded-full bg-primary transition-[width]"
									style:width={`${Math.min(100, Math.max(4, media.processing_progress ?? 0))}%`}
								></div>
							</div>
						</div>
					{:else if failed}
						<div
							class="absolute inset-x-2 bottom-2 z-[2] rounded-lg bg-destructive/90 px-2 py-2 text-xs text-destructive-foreground shadow-sm"
						>
							<p class="line-clamp-2">
								{isVideo(media.mime_type)
									? media.analysis_error || m.media_video_processing_failed()
									: m.media_processing_failed()}
							</p>
							{#if canEdit && isVideo(media.mime_type)}
								<Button
									type="button"
									variant="secondary"
									size="sm"
									class="relative z-10 mt-2 h-8"
									onclick={() => onRetry(media)}
								>
									{m.common_retry()}
								</Button>
							{/if}
						</div>
					{/if}

					{#if canEdit && !trash}
						<button
							type="button"
							class={cn(
								'media-tile-control absolute start-2 top-2 z-10 flex items-center justify-center rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
								selecting || selected
									? 'opacity-100'
									: 'opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:hidden'
							)}
							aria-label={selected
								? m.media_deselect_item({ name })
								: m.media_select_item({ name })}
							aria-pressed={selected}
							onclick={(event) => onSelect(media, event.shiftKey)}
						>
							<span
								class={cn(
									'flex size-5 items-center justify-center rounded-md border-2 shadow-sm',
									selected
										? 'border-primary bg-primary text-primary-foreground'
										: 'border-background bg-background/80'
								)}
								aria-hidden="true"
							>
								{#if selected}<ThemeIcon role="check" class="size-3.5" />{/if}
							</span>
						</button>
					{/if}

					{#if canEdit && !selecting && !trash}
						<Button
							variant="ghost"
							size="icon-sm"
							class={cn(
								'absolute end-2 top-2 z-10 rounded-full bg-background/85 hover:bg-background',
								media.is_favorite
									? 'opacity-100'
									: 'opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100'
							)}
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

				<div class="flex min-w-0 flex-1 items-start gap-1 p-2.5 pe-1.5">
					<div class="min-w-0 flex-1">
						<TruncatedText as="p" text={name} class="text-sm font-medium" />
						<p class="mt-0.5 truncate text-xs text-muted-foreground">
							{#if trash}
								{m.media_trash_purge_date({
									date: formatDate(media.purge_after || media.trashed_at || media.created_at)
								})}
							{:else}
								<bdi>{formatSize(media.size)}</bdi> · <bdi>{formatDate(media.created_at)}</bdi>
							{/if}
						</p>
						{#if tileTags.length > 0 && !trash}
							<ul class="mt-1.5 flex min-w-0 flex-wrap gap-1" aria-label={m.common_tags()}>
								{#each tileTags.slice(0, 2) as tag (tag.id)}
									<li class="max-w-full min-w-0">
										{#if onFilterTag && !selecting}
											<button
												type="button"
												class="block max-w-full truncate rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
												title={m.media_filter_by_tag()}
												onclick={() => onFilterTag(tag.id)}
											>
												<bdi>{tag.name}</bdi>
											</button>
										{:else}
											<span
												class="block max-w-full truncate rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
											>
												<bdi>{tag.name}</bdi>
											</span>
										{/if}
									</li>
								{/each}
								{#if tileTags.length > 2}
									<li class="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
										+{tileTags.length - 2}
									</li>
								{/if}
							</ul>
						{/if}
						{#if trash && canEdit}
							<Button
								class="mt-2 w-full"
								variant="outline"
								size="sm"
								onclick={() => onRestore(media)}
							>
								<ThemeIcon role="refresh" />
								{m.common_restore()}
							</Button>
						{/if}
					</div>
					{#if showMenu}
						<ObjectActionsMenu
							label={m.common_actions_for({ name })}
							{entries}
							bind:open={menuOpen}
							class="-mt-1 shrink-0 opacity-0 group-hover/tile:opacity-100 group-has-focus-visible/tile:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100"
						/>
					{/if}
				</div>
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
	.media-tile-control {
		width: 2rem;
		height: 2rem;
	}
</style>
