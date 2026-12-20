<!--
	Media details: preview, alt text, tags and where the media is used, with
	"Use in post" as the main action. Previous and next (buttons or the arrow
	keys) step through the visible library without closing.
-->
<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { mediaUsageQueryOptions } from '@openpost/query-catalog';
	import { resolveAppPath } from '#lib/app-path.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import MediaInspectorPreview from '#lib/components/media-inspector-preview.svelte';
	import MediaUsageList from '#lib/components/media-usage-list.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import type { MediaTag } from '#lib/media-tags.ts';
	import { mediaQueryAPI } from '#lib/query/media.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		canDeleteMedia,
		formatSize,
		isImage,
		isVideo,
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
		onPrevious?: () => void;
		onNext?: () => void;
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
		onRename: (media: MediaItem) => void;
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
		onPrevious,
		onNext,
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

	const actionClass = 'min-h-11 max-w-full wrap-anywhere md:min-h-8';

	let replaceInput = $state<HTMLInputElement | null>(null);
	let altSaving = $state(false);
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
	const trashed = $derived(Boolean(media?.trashed_at));

	async function saveAlt(): Promise<void> {
		if (!media || altSaving) return;
		altSaving = true;
		try {
			await onSaveAlt(media, altText);
		} finally {
			altSaving = false;
		}
	}

	function replaceChosen(): void {
		const file = replaceInput?.files?.[0];
		if (replaceInput) replaceInput.value = '';
		if (file && media) void onReplace(media, file);
	}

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
		const step = forward ? onNext : onPrevious;
		if (!step) return;
		event.preventDefault();
		step();
	}
</script>

<Dialog.Root {open} {onOpenChange}>
	<Dialog.Content
		mobileLayout="fullscreen"
		class="grid-cols-1 content-start overflow-y-auto sm:max-h-[min(860px,calc(100dvh-2rem))] sm:max-w-3xl sm:p-6"
		onkeydown={stepWithKeys}
	>
		<Dialog.Header class="border-b pb-4 sm:pe-10">
			<div class="flex min-w-0 flex-col items-start gap-1 sm:flex-row sm:gap-3">
				<div class="min-w-0 max-sm:pe-10 sm:flex-1">
					<Dialog.Title class="wrap-anywhere" dir="auto"
						>{media?.original_filename || m.media_details()}</Dialog.Title
					>
					<Dialog.Description>
						{#if media}
							<bdi>{formatSize(media.size)}</bdi> · <bdi>{formatDate(media.created_at)}</bdi>
						{/if}
					</Dialog.Description>
				</div>
				{#if position && position.total > 1}
					<div class="flex max-w-full shrink-0 items-center gap-1">
						<span class="me-1 text-xs wrap-anywhere text-muted-foreground tabular-nums">
							{m.media_position({ index: position.index, total: position.total })}
						</span>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={m.media_previous_item()}
							disabled={!onPrevious}
							onclick={() => onPrevious?.()}
						>
							<ThemeIcon role="chevron-left" />
						</Button>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={m.media_next_item()}
							disabled={!onNext}
							onclick={() => onNext?.()}
						>
							<ThemeIcon role="chevron-right" />
						</Button>
					</div>
				{/if}
			</div>
		</Dialog.Header>
		{#if deletionBlocked}
			<InlineNotice tone="info" message={m.media_delete_blocked()} />
		{/if}

		{#if media}
			{#key media.id}
				<MediaInspectorPreview
					{media}
					{tags}
					{canEdit}
					bind:altText
					{altSaving}
					{formatDate}
					{onToggleTag}
					{onCreateTag}
					onSaveAlt={saveAlt}
					{onRetryAnalysis}
				/>
			{/key}
			{#if !trashed}
				<div class="flex flex-wrap items-center gap-2 border-y py-3">
					{#if canEdit}
						<Button size="sm" multiline class={actionClass} onclick={() => onUseInPost(media!)}>
							<ThemeIcon role="compose" />
							{m.media_use_in_post()}
						</Button>
					{/if}
					{#if isImage(media.mime_type) && canEdit && editorEnabled}
						<Button
							variant="outline"
							size="sm"
							multiline
							class={actionClass}
							onclick={() => onEditImage(media!)}
						>
							<ThemeIcon role="appearance" />
							{m.media_edit_image_editor()}
						</Button>
					{/if}
					{#if isVideo(media.mime_type) && canEdit}
						<Button
							variant="outline"
							size="sm"
							multiline
							class={actionClass}
							onclick={() => onEditVideo(media!)}
						>
							<ThemeIcon role="video" />
							{m.media_edit_video_editor()}
						</Button>
					{/if}
					{#if canEdit}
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
					<DropdownMenu.Root>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button {...props} variant="outline" size="sm" multiline class={actionClass}>
									<ThemeIcon role="more-horizontal" />
									{m.common_more_actions()}
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
						<DropdownMenu.Content align="start" class="w-52">
							{#if (media.source === 'screenshot_template' || media.source === 'meme_generator') && canEdit}
								<DropdownMenu.Item>
									{#snippet child({ props })}
										<a
											{...props}
											href={resolveAppPath(`/templates?media=${encodeURIComponent(media!.id)}`)}
										>
											<ThemeIcon role="editors" />
											{m.templates_use_recipe()}
										</a>
									{/snippet}
								</DropdownMenu.Item>
							{/if}
							{#if isImage(media.mime_type) && canEdit && editorEnabled}
								<DropdownMenu.Item onSelect={() => onEditImage(media!, 'crop')}>
									<ThemeIcon role="edit" />
									{m.image_editor_crop()}
								</DropdownMenu.Item>
								<DropdownMenu.Item onSelect={() => onEditImage(media!, 'remove-background')}>
									<ThemeIcon role="sparkles" />
									{m.common_remove_background()}
								</DropdownMenu.Item>
							{/if}
							{#if canEdit}
								<DropdownMenu.Item onSelect={() => onRename(media!)}>
									<ThemeIcon role="edit" />
									{m.common_rename()}
								</DropdownMenu.Item>
								<DropdownMenu.Item
									disabled={!canDeleteMedia(media)}
									onSelect={() => replaceInput?.click()}
								>
									<ThemeIcon role="swap" />
									{m.media_replace_file()}
								</DropdownMenu.Item>
								<DropdownMenu.Item onSelect={() => onDuplicate(media!)}>
									<ThemeIcon role="copy" />
									{m.common_duplicate()}
								</DropdownMenu.Item>
							{/if}
							<DropdownMenu.Item onSelect={() => onDownload(media!)}>
								<ThemeIcon role="download" />
								{m.common_download()}
							</DropdownMenu.Item>
						</DropdownMenu.Content>
					</DropdownMenu.Root>
					{#if canEdit}
						<Tip label={canDeleteMedia(media) ? '' : m.media_delete_blocked()}>
							{#snippet trigger(tipProps)}
								<span {...tipProps} class="ms-auto inline-flex">
									<Button
										variant="ghost"
										size="sm"
										class="text-destructive hover:bg-destructive/10 hover:text-destructive"
										onclick={() => onDelete(media!)}
									>
										<ThemeIcon role="delete" />
										{m.common_delete()}
									</Button>
								</span>
							{/snippet}
						</Tip>
					{/if}
				</div>
			{/if}
		{/if}

		<MediaUsageList
			{usages}
			usagesLoading={usage.isFetching}
			usagesReady={usage.isSuccess}
			usagesError={usageError}
			{media}
			{timeZone}
			onShowUsage={() => void usage.refetch()}
		/>
	</Dialog.Content>
</Dialog.Root>
