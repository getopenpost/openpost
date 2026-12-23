<!--
	One item from the library: the picture on one side, what you can do with it and
	what is known about it on the other. The arrow keys, or the buttons at the edges
	of the picture, step through the visible wall without closing.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { mediaUsageQueryOptions } from '@openpost/query-catalog';
	import { resolveAppPath } from '#lib/app-path.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import GridAltEditor from '#lib/components/grid-alt-editor.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import MediaInspectorPreview from '#lib/components/media-inspector-preview.svelte';
	import MediaNameField from '#lib/components/media-name-field.svelte';
	import MediaTagPicker from '#lib/components/media-tag-picker.svelte';
	import MediaUsageList from '#lib/components/media-usage-list.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import type { MediaTag } from '#lib/media-tags.ts';
	import { mediaQueryAPI } from '#lib/query/media.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		canDeleteMedia,
		formatSize,
		formatVideoDuration,
		isImage,
		isVideo,
		mediaSourceLabel,
		normalizeMediaUsage,
		type MediaItem
	} from '#lib/media-presentation.ts';

	interface Props {
		open: boolean;
		onOpenChange: (open: boolean) => void;
		media: MediaItem | null;
		workspaceId: string;
		deletionBlocked: boolean;
		canEdit: boolean;
		editorEnabled: boolean;
		timeZone: string;
		formatDate: (dateStr: string) => string;
		tags: MediaTag[];
		/** 1-based position in the visible list, when there is more than one item. */
		position?: { index: number; total: number } | null;
		/** The items either side in the visible list. */
		previous?: MediaItem;
		next?: MediaItem;
		onStep: (media: MediaItem) => void;
		onUseInPost: (media: MediaItem) => void;
		onRetryAnalysis: (media: MediaItem) => void;
		onToggleTag: (
			mediaID: string,
			tagID: string,
			selected: boolean
		) => void | Promise<boolean | void>;
		onCreateTag: (mediaID: string, name: string) => void | Promise<boolean | void>;
		onSaveAlt: (media: MediaItem, altText: string) => Promise<boolean>;
		onEditImage: (media: MediaItem, action?: string) => void;
		onEditVideo: (media: MediaItem) => void;
		onRename: (media: MediaItem, name: string) => Promise<void>;
		onDuplicate: (media: MediaItem) => void;
		onReplace: (media: MediaItem, file: File) => void | Promise<void>;
		onDownload: (media: MediaItem) => void;
		onDelete: (media: MediaItem) => void;
	}

	let {
		open,
		onOpenChange,
		media,
		workspaceId,
		deletionBlocked,
		canEdit,
		editorEnabled,
		timeZone,
		formatDate,
		tags,
		position = null,
		previous,
		next,
		onStep,
		onUseInPost,
		onRetryAnalysis,
		onToggleTag,
		onCreateTag,
		onSaveAlt,
		onEditImage,
		onEditVideo,
		onRename,
		onDuplicate,
		onReplace,
		onDownload,
		onDelete
	}: Props = $props();

	const actionClass = '[@media(pointer:coarse)]:h-11';
	const stepClass =
		'absolute top-1/2 z-[2] size-9 -translate-y-1/2 rounded-full bg-background/90 shadow-sm hover:bg-background [@media(pointer:coarse)]:size-11';

	let replaceInput = $state<HTMLInputElement | null>(null);
	/** The alt text being edited; starts from the saved text whenever another item opens. */
	let altText = $derived.by(() => {
		void media?.id;
		return untrack(() => media?.alt_text ?? '');
	});

	const usage = createQuery(() => ({
		...mediaUsageQueryOptions(mediaQueryAPI, workspaceId, media?.id ?? ''),
		enabled: open && Boolean(workspaceId && media?.id)
	}));
	const usages = $derived((usage.data?.usage ?? []).map(normalizeMediaUsage));
	const usageError = $derived(
		usage.isError ? toUserMessage(usage.error, m.media_usage_load_failed()) : ''
	);
	let renaming = $derived.by(() => {
		void media?.id;
		return false;
	});
	const facts = $derived(
		media
			? [
					media.width && media.height ? `${media.width} × ${media.height}` : '',
					media.duration_ms > 0 ? formatVideoDuration(media.duration_ms) : '',
					formatSize(media.size),
					formatDate(media.created_at)
				]
					.filter(Boolean)
					.join(' · ')
			: ''
	);
	const trashed = $derived(Boolean(media?.trashed_at));

	function replaceChosen(): void {
		const file = replaceInput?.files?.[0];
		if (replaceInput) replaceInput.value = '';
		if (file && media) void onReplace(media, file);
	}

	/** The last alt text sent, so leaving the field and stepping on save it once. */
	let sentAlt = '';

	/** Alt text saves by itself: on leaving the field, stepping to another item or closing. */
	async function saveAlt(): Promise<boolean> {
		if (!media || !canEdit) return false;
		const text = altText.trim();
		const key = `${media.id}\u0000${text}`;
		if (text === (media.alt_text ?? '') || key === sentAlt) return true;
		sentAlt = key;
		const saved = await onSaveAlt(media, altText);
		if (sentAlt === key) sentAlt = '';
		return saved;
	}

	function step(target: MediaItem | undefined): void {
		if (!target) return;
		void saveAlt();
		onStep(target);
	}

	/** Loads the pictures either side, so the arrow keys answer at once. */
	function preload(item: MediaItem | undefined): void {
		if (item && isImage(item.mime_type)) new Image().src = getAuthenticatedMediaURL(item.url);
	}

	$effect(() => {
		if (!open || trashed) return;
		preload(next);
		preload(previous);
	});

	function stepWithKeys(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		const target = event.target instanceof Element ? event.target : null;
		if (
			target?.closest(
				'input, textarea, select, [contenteditable="true"], [role="listbox"], [role="menu"], video, audio'
			)
		)
			return;
		const rtl = target ? getComputedStyle(target).direction === 'rtl' : false;
		const forward = (event.key === 'ArrowRight') !== rtl;
		event.preventDefault();
		step(forward ? next : previous);
	}

	// FFmpeg reports MP4 and QuickTime through one demuxer family ("mov,mp4,...")
	// and records its first name. Prefer the uploaded type's own name.
	function displayFormat(item: MediaItem): string {
		const type = item.mime_type.split('/')[1]?.toUpperCase() ?? item.mime_type;
		if (!isVideo(item.mime_type)) return type;
		const container =
			item.container_format && !(item.container_format === 'mov' && type === 'MP4')
				? item.container_format.toUpperCase()
				: type;
		return [container, item.video_codec, item.audio_codec].filter(Boolean).join(' · ');
	}
</script>

<Dialog.Root
	{open}
	onOpenChange={(nextOpen) => {
		if (!nextOpen) void saveAlt();
		onOpenChange(nextOpen);
	}}
>
	<Dialog.Content
		mobileLayout="fullscreen"
		class="grid-cols-1 content-start gap-0 p-0 md:h-[min(40rem,calc(100dvh-2rem))] md:max-w-[min(68rem,calc(100%-3rem))] md:grid-cols-[minmax(0,1fr)_21rem] md:grid-rows-[minmax(0,1fr)] md:overflow-hidden"
		onkeydown={stepWithKeys}
		onEscapeKeydown={(event) => {
			if (renaming) event.preventDefault();
		}}
	>
		{#if media}
			<div
				class="relative h-[44dvh] bg-muted/50 md:h-auto md:border-e"
				data-testid="media-viewer-stage"
			>
				<!-- Below md the close button sits over this side, so the picture starts under it. -->
				<div class="absolute inset-0 max-md:top-9">
					{#key media.id}<MediaInspectorPreview {media} />{/key}
				</div>
				{#if position && position.total > 1}
					<Button
						variant="ghost"
						size="icon"
						class={[stepClass, 'start-3']}
						aria-label={m.media_previous_item()}
						disabled={!previous}
						onclick={() => step(previous)}
					>
						<ThemeIcon role="chevron-left" />
					</Button>
					<Button
						variant="ghost"
						size="icon"
						class={[stepClass, 'end-3']}
						aria-label={m.media_next_item()}
						disabled={!next}
						onclick={() => step(next)}
					>
						<ThemeIcon role="chevron-right" />
					</Button>
				{/if}
			</div>

			<div class="flex min-h-0 min-w-0 flex-col">
				<div class="min-h-0 flex-1 space-y-5 p-5 md:overflow-y-auto">
					<div class="md:pe-9">
						<Dialog.Title class="sr-only"
							>{media.original_filename || m.media_details()}</Dialog.Title
						>
						{#key media.id}
							<MediaNameField
								name={media.original_filename || m.media_details()}
								canEdit={canEdit && !trashed}
								bind:editing={renaming}
								onRename={(name) => onRename(media!, name)}
							/>
						{/key}
						<Dialog.Description class="mt-0.5 text-xs text-muted-foreground tabular-nums">
							<bdi>{facts}</bdi>
						</Dialog.Description>
					</div>

					{#if canEdit && !trashed}
						<div class="flex gap-2">
							<Button class={['flex-1', actionClass]} onclick={() => onUseInPost(media!)}>
								<ThemeIcon role="compose" />
								{m.media_use_in_post()}
							</Button>
							{#if isImage(media.mime_type) && editorEnabled}
								<Button
									variant="outline"
									class={actionClass}
									aria-label={m.media_edit_image_editor()}
									onclick={() => onEditImage(media!)}
								>
									<ThemeIcon role="edit" />
									{m.common_edit()}
								</Button>
							{:else if isVideo(media.mime_type)}
								<Button
									variant="outline"
									class={actionClass}
									aria-label={m.media_edit_video_editor()}
									onclick={() => onEditVideo(media!)}
								>
									<ThemeIcon role="edit" />
									{m.common_edit()}
								</Button>
							{/if}
						</div>
						<Input
							bind:ref={replaceInput}
							type="file"
							class="sr-only"
							tabindex={-1}
							aria-hidden="true"
							accept={media.mime_type.split('/')[0] + '/*'}
							onchange={replaceChosen}
						/>
					{/if}

					{#if media.processing_status === 'failed' || (isVideo(media.mime_type) && media.analysis_status === 'failed')}
						<InlineNotice
							tone="error"
							message={isVideo(media.mime_type)
								? media.analysis_error || m.media_video_processing_failed()
								: m.media_processing_failed()}
						>
							{#snippet actions()}
								{#if canEdit && isVideo(media!.mime_type)}
									<Button variant="outline" size="sm" onclick={() => onRetryAnalysis(media!)}>
										{m.common_retry()}
									</Button>
								{/if}
							{/snippet}
						</InlineNotice>
					{/if}

					{#if canEdit || media.tags.length > 0}
						<div
							class="flex flex-wrap items-center gap-1.5"
							role="group"
							aria-label={m.common_tags()}
						>
							{#each media.tags as tagID (tagID)}
								{@const tag = tags.find((item) => item.id === tagID)}
								{#if tag}
									<span
										class="inline-flex h-8 max-w-full items-center rounded-full bg-muted ps-3 text-xs font-medium {canEdit
											? 'pe-1'
											: 'pe-3'}"
									>
										<bdi class="truncate">{tag.name}</bdi>
										{#if canEdit}
											<button
												type="button"
												class="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
												aria-label={m.media_upload_remove({ name: tag.name })}
												onclick={() => void onToggleTag(media!.id, tagID, false)}
											>
												<ThemeIcon role="close" class="size-3" />
											</button>
										{/if}
									</span>
								{/if}
							{/each}
							{#if canEdit}
								<MediaTagPicker
									{tags}
									selectedIds={media.tags}
									canEdit
									variant="ghost"
									class="text-muted-foreground"
									onToggle={(tagID, selected) => onToggleTag(media!.id, tagID, selected)}
									onCreate={(name) => onCreateTag(media!.id, name)}
								/>
							{/if}
						</div>
					{/if}

					<div
						onfocusout={(event) => {
							const target = event.relatedTarget;
							if (!(target instanceof Node && event.currentTarget.contains(target))) void saveAlt();
						}}
					>
						{#key media.id}
							<GridAltEditor
								mediaId={media.id}
								value={altText}
								savedValue={media.alt_text}
								canEdit={canEdit && !trashed}
								variant="panel"
								onChange={(value) => (altText = value)}
								onCommit={saveAlt}
							/>
						{/key}
					</div>

					<MediaUsageList
						{usages}
						usagesLoading={usage.isFetching}
						usagesReady={usage.isSuccess}
						usagesError={usageError}
						{media}
						{timeZone}
						onShowUsage={() => void usage.refetch()}
					/>

					<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
						<dt class="text-muted-foreground">{m.media_type()}</dt>
						<dd class="text-end wrap-anywhere">{displayFormat(media)}</dd>
						<dt class="text-muted-foreground">{m.media_source()}</dt>
						<dd class="text-end wrap-anywhere">{mediaSourceLabel(media.source)}</dd>
						{#if media.design_document_id}
							<dt class="text-muted-foreground">{m.media_design()}</dt>
							<dd class="text-end">
								<a
									href={resolveAppPath(
										`/image-editor/${encodeURIComponent(media.design_document_id)}`
									)}
									class="font-medium text-primary hover:underline"
								>
									{m.media_open_design()}
								</a>
							</dd>
						{/if}
					</dl>
				</div>

				{#if !trashed}
					<div class="shrink-0 border-t p-3 max-md:sticky max-md:bottom-0 max-md:bg-background">
						{#if deletionBlocked}
							<InlineNotice tone="info" message={m.media_delete_blocked()} class="mb-2" />
						{/if}
						<div class="flex items-center gap-1">
							<Button
								variant="ghost"
								size="sm"
								class={actionClass}
								onclick={() => onDownload(media!)}
							>
								<ThemeIcon role="download" />
								{m.common_download()}
							</Button>
							{#if canEdit}
								<Button
									variant="ghost"
									size="sm"
									class={[
										'text-destructive hover:bg-destructive/10 hover:text-destructive',
										actionClass
									]}
									onclick={() => onDelete(media!)}
								>
									<ThemeIcon role="delete" />
									{m.common_delete()}
								</Button>
								<DropdownMenu.Root>
									<DropdownMenu.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												variant="ghost"
												size="icon-sm"
												class="ms-auto [@media(pointer:coarse)]:size-11"
												aria-label={m.common_more_actions()}
											>
												<ThemeIcon role="more-horizontal" />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end" class="w-56">
										{#if media.source === 'screenshot_template' || media.source === 'meme_generator'}
											<DropdownMenu.Item>
												{#snippet child({ props })}
													<a
														{...props}
														href={resolveAppPath(
															`/templates?media=${encodeURIComponent(media!.id)}`
														)}
													>
														<ThemeIcon role="editors" />
														{m.templates_use_recipe()}
													</a>
												{/snippet}
											</DropdownMenu.Item>
										{/if}
										{#if isImage(media.mime_type) && editorEnabled}
											<DropdownMenu.Item onSelect={() => onEditImage(media!, 'crop')}>
												<ThemeIcon role="edit" />
												{m.image_editor_crop()}
											</DropdownMenu.Item>
											<DropdownMenu.Item onSelect={() => onEditImage(media!, 'remove-background')}>
												<ThemeIcon role="sparkles" />
												{m.common_remove_background()}
											</DropdownMenu.Item>
										{/if}
										<DropdownMenu.Item
											disabled={!canDeleteMedia(media)}
											reason={canDeleteMedia(media) ? undefined : m.media_replace_in_use()}
											onSelect={() => replaceInput?.click()}
										>
											<ThemeIcon role="swap" />
											{m.media_replace_file()}
										</DropdownMenu.Item>
										<DropdownMenu.Item onSelect={() => onDuplicate(media!)}>
											<ThemeIcon role="copy" />
											{m.common_duplicate()}
										</DropdownMenu.Item>
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							{/if}
						</div>
					</div>
				{/if}
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>
