<script lang="ts">
	import { untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { stockProvidersQueryOptions } from '@openpost/query-catalog';
	import { mediaQueryAPI } from '#lib/query/media.ts';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import * as Tabs from '@openpost/ui/components/tabs';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { mediaGenerationConnectionQuery } from '#lib/query/media-generation.ts';
	import type { MediaUploadResult } from '#lib/media-upload-client.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { VideoConstraint } from '#lib/video/types.ts';
	import { m } from '#lib/paraglide/messages.js';

	type SourceMode = 'device' | 'camera' | 'stock' | 'generate';

	let {
		open = $bindable(false),
		workspaceId,
		accept = ['image/*', 'video/*', 'audio/*'],
		maxFiles = 10,
		retentionClass = 'library',
		tagId,
		videoConstraints = [],
		initialSource = 'upload',
		initialFiles = [],
		showLibrary = false,
		onOpenLibrary,
		onInitialFilesConsumed,
		onDeviceFiles,
		onUploaded
	}: {
		open?: boolean;
		workspaceId: string;
		accept?: string[];
		maxFiles?: number;
		retentionClass?: 'library' | 'temporary';
		tagId?: string;
		videoConstraints?: VideoConstraint[];
		initialSource?: 'upload' | 'camera' | 'stock';
		initialFiles?: File[];
		showLibrary?: boolean;
		onOpenLibrary?: () => void;
		onInitialFilesConsumed?: () => void;
		/** Takes chosen, dropped or pasted files instead of uploading them in the dialog. */
		onDeviceFiles?: (files: File[]) => void;
		onUploaded: (results: MediaUploadResult[]) => void | Promise<void>;
	} = $props();

	let source = $state<SourceMode>('device');
	let panel = $state<{ pendingCount: () => number } | undefined>();
	/** Files that closing would discard; set while the discard question shows. */
	let discardCount = $state(0);
	const acceptsStockKind = $derived(
		accept.some(
			(item) =>
				item === 'image/*' ||
				item.startsWith('image/') ||
				item === 'video/*' ||
				item.startsWith('video/')
		)
	);
	const stockProviders = createQuery(() => ({
		...stockProvidersQueryOptions(mediaQueryAPI),
		enabled: open && acceptsStockKind
	}));
	// Offer stock search only when a provider is configured; an error keeps the tab so it can explain.
	const canUseStock = $derived(
		acceptsStockKind &&
			(stockProviders.isError || (stockProviders.data?.providers?.length ?? 0) > 0)
	);

	const generation = createQuery(() => ({
		...mediaGenerationConnectionQuery(workspaceId),
		enabled: open && Boolean(workspaceId)
	}));
	// Admins see the tab before there is a key, because they can add one there.
	const canGenerate = $derived(Boolean(generation.data?.configured || generation.data?.can_manage));

	function initialize(): void {
		untrack(() => {
			source =
				initialFiles.length > 0 ? 'device' : initialSource === 'upload' ? 'device' : initialSource;
		});
	}

	/** Closing never silently drops queued or running uploads: it asks first. */
	function requestOpen(nextOpen: boolean): void {
		if (nextOpen) {
			open = true;
			initialize();
			return;
		}
		const pending = panel?.pendingCount() ?? 0;
		if (pending > 0) {
			discardCount = pending;
			return;
		}
		close();
	}

	function close(): void {
		discardCount = 0;
		open = false;
	}

	async function completeUpload(
		results: MediaUploadResult[],
		outcome: { allSucceeded: boolean }
	): Promise<void> {
		await onUploaded(results);
		if (outcome.allSucceeded) close();
	}

	function openLibrary(): void {
		requestOpen(false);
		if (!open) onOpenLibrary?.();
	}
</script>

<Dialog.Root bind:open={() => open, requestOpen}>
	<Dialog.Content
		mobileLayout="fullscreen"
		class={[
			'flex flex-col gap-0 overflow-hidden p-0',
			source === 'generate' ? 'sm:max-w-4xl' : 'sm:max-w-2xl'
		]}
	>
		<div class="contents" {@attach initialize}></div>
		<Dialog.Header class="shrink-0 border-b px-5 py-4 pe-14">
			<Dialog.Title>{m.media_upload_title()}</Dialog.Title>
		</Dialog.Header>

		<div class="flex shrink-0 items-center gap-2 border-b px-4 py-2">
			<Tabs.Root
				value={source}
				onValueChange={(next) => (source = next as SourceMode)}
				class="min-w-0 flex-1 overflow-x-auto"
			>
				<Tabs.List class="max-w-full" aria-label={m.media_source()}>
					<Tabs.Trigger value="device">
						<ThemeIcon role="upload" />
						{m.media_upload_device()}
					</Tabs.Trigger>
					{#if accept.some((item) => item === 'image/*' || item.startsWith('image/'))}
						<Tabs.Trigger value="camera">
							<ThemeIcon role="camera" />
							{m.common_camera()}
						</Tabs.Trigger>
					{/if}
					{#if canUseStock}
						<Tabs.Trigger value="stock">
							<ThemeIcon role="image" />
							{m.stock_media()}
						</Tabs.Trigger>
					{/if}
					{#if canGenerate}
						<Tabs.Trigger value="generate">
							<ThemeIcon role="sparkles" />
							{m.common_generate()}
						</Tabs.Trigger>
					{/if}
				</Tabs.List>
			</Tabs.Root>
			{#if showLibrary}
				<Button
					variant="ghost"
					size="sm"
					class="min-h-9 shrink-0 [@media(pointer:coarse)]:min-h-11"
					onclick={openLibrary}
				>
					<ThemeIcon role="media" />
					{m.media_picker_library()}
				</Button>
			{/if}
		</div>

		{#if discardCount > 0}
			<div
				class="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-3"
				role="alertdialog"
				aria-labelledby="media-upload-discard"
			>
				<p id="media-upload-discard" class="min-w-0 flex-1 text-sm font-medium">
					{discardCount === 1
						? m.media_upload_discard_one()
						: m.media_upload_discard_many({ count: discardCount })}
				</p>
				<Button variant="outline" size="sm" onclick={() => (discardCount = 0)}>
					{m.media_upload_keep()}
				</Button>
				<Button variant="destructive" size="sm" onclick={close}>
					{m.media_upload_discard_action()}
				</Button>
			</div>
		{/if}

		<div class="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
			{#if source === 'generate'}
				{#await import('#lib/components/media-generation/generate-panel.svelte')}
					<div role="status">
						<span class="sr-only">{m.common_loading()}</span>
						<Skeleton class="min-h-57 rounded-2xl" />
					</div>
				{:then { default: GeneratePanel }}
					<GeneratePanel {workspaceId} {accept} />
				{:catch}
					<InlineNotice tone="error" message={m.media_picker_load_failed()}>
						{#snippet actions()}
							<Button variant="outline" onclick={() => window.location.reload()}
								>{m.common_refresh()}</Button
							>
						{/snippet}
					</InlineNotice>
				{/await}
			{:else}
				{#key source}
					{#await import('#lib/components/media-acquisition-panel.svelte')}
						<div role="status">
							<span class="sr-only">{m.common_loading()}</span>
							<Skeleton class="min-h-57 rounded-2xl" />
						</div>
					{:then module}
						<module.default
							bind:this={panel}
							mode={source}
							{workspaceId}
							{accept}
							{maxFiles}
							{retentionClass}
							{tagId}
							{videoConstraints}
							{initialFiles}
							{onInitialFilesConsumed}
							{onDeviceFiles}
							onUploaded={completeUpload}
						/>
					{:catch}
						<InlineNotice tone="error" message={m.media_picker_load_failed()}>
							{#snippet actions()}
								<Button variant="outline" onclick={() => window.location.reload()}
									>{m.common_refresh()}</Button
								>
							{/snippet}
						</InlineNotice>
					{/await}
				{/key}
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
