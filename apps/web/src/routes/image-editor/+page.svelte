<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { imageEditorErrorMessage } from '#lib/image-editor/animation-error-message.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onMount } from 'svelte';
	import { createQuery, createInfiniteQuery } from '@tanstack/svelte-query';
	import {
		imageEditorConfigQueryOptions,
		imageEditorDesignCatalogQueryOptions,
		imageEditorPublicTemplatesQueryOptions,
		imageEditorTemplatesQueryOptions
	} from '@openpost/query-catalog';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		createImageEditorDesign,
		deleteImageEditorDesign,
		restoreImageEditorDesign,
		instantiateImageEditorTemplate
	} from '#lib/image-editor/api.ts';
	import {
		cloudCreationBlock,
		CloudCreationDenied,
		refreshAfterDenial
	} from '#lib/cloud-creation.ts';
	import { createDesignOrLocal, customImageEditorPreset } from '#lib/image-editor/create-design.ts';
	import { migrateGuestImageEditorDesign } from '#lib/image-editor/guest-migration.ts';
	import { Button } from '@openpost/ui/components/button';
	import AppSelect from '#lib/components/app-select.svelte';
	import { Input } from '@openpost/ui/components/input';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import EditorStart from '#lib/components/editor-start.svelte';
	import EditorChatStart from '#lib/editor-agent/chat/editor-chat-start.svelte';
	import { KeptChats } from '#lib/editor-agent/chat/kept.ts';
	import type { StartSize } from '#lib/editor-agent/chat/start-size.ts';
	import ImageEditorStartSections from '#lib/image-editor/components/image-editor-start-sections.svelte';
	import LocalDesignsNotice from '#lib/image-editor/components/local-designs-notice.svelte';
	import ImageEditorDesignCard from '#lib/image-editor/components/image-editor-design-card.svelte';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import {
		createGuestImageEditorDesign,
		createGuestImageEditorDesignFromImage,
		createGuestImageEditorDesignFromTemplate,
		deleteGuestImageEditorDesign,
		listGuestImageEditorDesigns,
		requestGuestImageEditorPersistence,
		warmGuestImageEditorPreviewMedia,
		type LocalImageEditorDesign
	} from '#lib/image-editor/local-persistence.ts';
	import { trackPublicImageEditorEvent } from '#lib/image-editor/public-telemetry.ts';
	import { imageEditorPresetName } from '#lib/image-editor/preset-name.ts';
	import {
		releaseLocalImageEditorMediaForDesign,
		releaseUnretainedLocalImageEditorMediaForDesign,
		retainLocalImageEditorMediaForDesign
	} from '#lib/image-editor/local-media-url.ts';
	import type { ImageEditorPreset, ImageEditorTemplate } from '#lib/image-editor/types.ts';
	import { imageEditorTemplateName as templateName } from '#lib/image-editor/template-name.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';

	let authState = $derived($auth);
	let storageChoice = $state<'cloud' | 'local' | null>(null);
	let trashOpen = $state(false);
	const workspaceID = $derived(
		authState.isAuthenticated ? (workspaceCtx.currentWorkspace?.id ?? '') : ''
	);
	let cloudDenied = $state.raw<CloudCreationDenied>();
	const cloudBlock = $derived(
		cloudCreationBlock(workspaceID ? workspaceCtx.currentWorkspace : null, cloudDenied)
	);
	const storageMode = $derived(
		cloudBlock ? 'local' : (storageChoice ?? (workspaceID ? 'cloud' : 'local'))
	);
	const cloudDesignsQuery = createInfiniteQuery(() =>
		imageEditorDesignCatalogQueryOptions<WebImageEditorQueryData>(
			imageEditorQueryAPI,
			workspaceID,
			{ limit: 24 }
		)
	);
	const cloudDesigns = $derived(
		workspaceID ? (cloudDesignsQuery.data?.pages.flatMap((page) => page.designs) ?? []) : []
	);
	const trashedDesignsOptions = $derived(
		imageEditorDesignCatalogQueryOptions<WebImageEditorQueryData>(
			imageEditorQueryAPI,
			workspaceID,
			{ limit: 24, trashed: true }
		)
	);
	const trashedDesignsQuery = createInfiniteQuery(() => ({
		...trashedDesignsOptions,
		enabled: trashOpen && trashedDesignsOptions.enabled
	}));
	const trashedDesigns = $derived(
		workspaceID ? (trashedDesignsQuery.data?.pages.flatMap((page) => page.designs) ?? []) : []
	);
	// A delete prunes every cached list, so the trash list restarts from the server.
	function reloadTrashedDesigns() {
		return queryClient.resetQueries({ queryKey: trashedDesignsOptions.queryKey, exact: true });
	}
	let restoring = $state('');
	async function restoreDesign(id: string): Promise<void> {
		if (restoring || !workspaceID) return;
		const targetWorkspace = workspaceID;
		restoring = id;
		error = '';
		try {
			await restoreImageEditorDesign(targetWorkspace, id);
			if (workspaceID !== targetWorkspace) return;
			await Promise.all([cloudDesignsQuery.refetch(), trashedDesignsQuery.refetch()]);
		} catch (cause) {
			if (workspaceID === targetWorkspace)
				error = imageEditorErrorMessage(cause) ?? m.image_editor_public_load_failed();
		} finally {
			restoring = '';
		}
	}

	let localLimit = $state(12);

	let localLoading = $state(true);
	let creating = $state('');
	let error = $state('');
	let localLoadError = $state('');
	let recentDesigns = $state.raw<LocalImageEditorDesign[]>([]);
	let fileInput = $state<HTMLInputElement | null>(null);
	let pendingDelete = $state<{ id: string; workspaceID: string } | null>(null);
	let deleteDialogOpen = $state(false);
	let pageHeading = $state<HTMLHeadingElement | null>(null);
	let recentHeading = $state<HTMLHeadingElement | null>(null);
	let deleteReturnFocus = $state<HTMLElement | null>(null);
	const noDesigns = $derived(
		Boolean(workspaceID) &&
			!localLoading &&
			!localLoadError &&
			cloudDesignsQuery.isSuccess &&
			cloudDesigns.length === 0 &&
			recentDesigns.length === 0
	);
	const configQuery = createQuery(() => imageEditorConfigQueryOptions(imageEditorQueryAPI));
	const templatesQuery = createQuery(() =>
		imageEditorPublicTemplatesQueryOptions<WebImageEditorQueryData>(imageEditorQueryAPI)
	);
	const workspaceTemplatesQuery = createQuery(() =>
		imageEditorTemplatesQueryOptions<WebImageEditorQueryData>(imageEditorQueryAPI, workspaceID)
	);
	const workspaceTemplates = $derived(
		workspaceID ? (workspaceTemplatesQuery.data ?? []).filter((template) => !template.built_in) : []
	);
	let enabled = $derived(configQuery.data?.enabled ?? true);
	let presets = $derived<ImageEditorPreset[]>(configQuery.data?.presets ?? []);
	let templates = $derived<ImageEditorTemplate[]>(templatesQuery.data ?? []);
	let blankPreset = $derived(
		presets.find((preset) => preset.key === 'instagram-square') ?? presets[0]
	);
	let loading = $derived(
		(configQuery.isPending && !configQuery.data) ||
			(templatesQuery.isPending && !templatesQuery.data)
	);
	let loadError = $derived(
		(configQuery.isError && !configQuery.data
			? toUserMessage(configQuery.error, m.image_editor_public_load_failed())
			: '') ||
			(templatesQuery.isError && !templatesQuery.data
				? toUserMessage(templatesQuery.error, m.image_editor_public_load_failed())
				: '')
	);
	let backgroundLoadError = $derived(
		(configQuery.isError && configQuery.data
			? toUserMessage(configQuery.error, m.image_editor_public_load_failed())
			: '') ||
			(templatesQuery.isError && templatesQuery.data
				? toUserMessage(templatesQuery.error, m.image_editor_public_load_failed())
				: '')
	);

	let mounted = false;
	function canOpen(targetWorkspace: string) {
		return mounted && (!targetWorkspace || workspaceID === targetWorkspace);
	}
	let localDesignLoadSequence = 0;
	const heldLocalDesignIDs = new Set<string>();
	onMount(() => {
		mounted = true;
		void loadLocalDesigns();
		return () => {
			mounted = false;
			for (const id of heldLocalDesignIDs) releaseLocalImageEditorMediaForDesign(id);
			heldLocalDesignIDs.clear();
		};
	});

	async function loadLocalDesigns(): Promise<void> {
		const sequence = ++localDesignLoadSequence;
		localLoading = true;
		localLoadError = '';
		try {
			const localDesigns = await listGuestImageEditorDesigns(localLimit);
			if (!mounted || sequence !== localDesignLoadSequence) {
				for (const design of localDesigns)
					releaseUnretainedLocalImageEditorMediaForDesign(design.id);
				return;
			}
			const nextIDs = new Set(localDesigns.map((design) => design.id));
			for (const id of heldLocalDesignIDs) {
				if (!nextIDs.has(id)) {
					releaseLocalImageEditorMediaForDesign(id);
					heldLocalDesignIDs.delete(id);
				}
			}
			for (const id of nextIDs) {
				if (heldLocalDesignIDs.has(id)) continue;
				retainLocalImageEditorMediaForDesign(id);
				heldLocalDesignIDs.add(id);
			}
			await Promise.all(
				localDesigns.map((record) => warmGuestImageEditorPreviewMedia(record.document))
			);
			if (!mounted || sequence !== localDesignLoadSequence) return;
			recentDesigns = localDesigns;
			trackPublicImageEditorEvent('image_editor_public_view', {
				returning_guest: localDesigns.length > 0
			});
		} catch (cause) {
			if (sequence === localDesignLoadSequence)
				localLoadError = imageEditorErrorMessage(cause) ?? m.image_editor_public_load_failed();
		} finally {
			if (sequence === localDesignLoadSequence) localLoading = false;
		}
	}

	async function retryLoad(): Promise<void> {
		await Promise.all([configQuery.refetch(), templatesQuery.refetch(), loadLocalDesigns()]);
	}

	async function startPreset(preset: ImageEditorPreset, request = ''): Promise<void> {
		if (creating) return;
		creating = preset.key;
		error = '';
		try {
			void requestGuestImageEditorPersistence();
			// The Assistant works on designs in the Workspace.
			const targetWorkspace = storageMode === 'cloud' || request ? workspaceID : '';
			const defaultTitle = imageEditorPresetName(preset).trim() || m.image_editor_untitled_design();
			const createInCloud = () =>
				createImageEditorDesign(targetWorkspace, {
					preset_key: preset.key,
					title: defaultTitle,
					width_px: preset.width_px,
					height_px: preset.height_px
				});
			const design = request
				? { ...(await createInCloud()), denied: undefined }
				: await createDesignOrLocal(targetWorkspace, createInCloud, () =>
						createGuestImageEditorDesign(preset, defaultTitle)
					);
			cloudDenied = design.denied ?? cloudDenied;
			if (!canOpen(targetWorkspace)) return;
			trackPublicImageEditorEvent('image_editor_design_started', {
				entry: 'preset',
				preset: preset.key
			});
			if (request) new KeptChats(targetWorkspace).start('image', design.id, request);
			await goto(resolveAppPath(`/image-editor/${design.id}`));
			refreshAfterDenial(design.denied);
		} catch (cause) {
			if (cause instanceof CloudCreationDenied) {
				// A described design needs the Assistant, so its words stay in the field.
				cloudDenied = cause;
				error =
					cause.reason === 'plan'
						? m.editor_agent_paid_plan_required()
						: m.editor_agent_no_edit_access();
				return;
			}
			error = imageEditorErrorMessage(cause) ?? m.image_editor_create_failed();
		} finally {
			creating = '';
		}
	}

	function startDescribed(request: string, size: StartSize): void {
		const preset = presets.find(
			(entry) => entry.width_px === size.width && entry.height_px === size.height
		);
		void startPreset(preset ?? customImageEditorPreset(size.width, size.height), request);
	}

	async function startCustom(customWidth: number, customHeight: number): Promise<void> {
		if (
			customWidth < 64 ||
			customHeight < 64 ||
			customWidth > 4096 ||
			customHeight > 4096 ||
			customWidth * customHeight > 25_000_000
		) {
			error = m.image_editor_resize_limits();
			return;
		}
		await startPreset(customImageEditorPreset(customWidth, customHeight));
	}

	async function startTemplate(template: ImageEditorTemplate): Promise<void> {
		if (creating || (!template.built_in && !workspaceID)) return;
		creating = template.id;
		error = '';
		try {
			void requestGuestImageEditorPersistence();
			const targetWorkspace = !template.built_in || storageMode === 'cloud' ? workspaceID : '';
			const design = await createDesignOrLocal(
				targetWorkspace,
				() => instantiateImageEditorTemplate(template.id, targetWorkspace, templateName(template)),
				() => createGuestImageEditorDesignFromTemplate(template, templateName(template))
			);
			cloudDenied = design.denied ?? cloudDenied;
			if (!canOpen(targetWorkspace)) return;
			trackPublicImageEditorEvent('image_editor_design_started', {
				entry: 'template',
				template: template.id
			});
			await goto(resolveAppPath(`/image-editor/${design.id}`));
			refreshAfterDenial(design.denied);
		} catch (cause) {
			error = imageEditorErrorMessage(cause) ?? m.image_editor_template_use_failed();
		} finally {
			creating = '';
		}
	}

	async function openImage(): Promise<void> {
		const input = fileInput;
		if (!input) return;
		const file = input.files?.[0];
		input.value = '';
		if (!file || creating) return;
		creating = 'image';
		error = '';
		try {
			const targetWorkspace = storageMode === 'cloud' ? workspaceID : '';
			void requestGuestImageEditorPersistence();
			const local = await createGuestImageEditorDesignFromImage(
				file,
				file.name.replace(/\.[^.]+$/u, '') || m.image_editor_untitled_design()
			);
			if (!canOpen(targetWorkspace)) return;
			const design = await createDesignOrLocal(
				targetWorkspace,
				() => migrateGuestImageEditorDesign(local.id, targetWorkspace, { discardLocal: true }),
				async () => local
			);
			cloudDenied = design.denied ?? cloudDenied;
			if (!canOpen(targetWorkspace)) return;
			trackPublicImageEditorEvent('image_editor_design_started', { entry: 'image' });
			await goto(resolveAppPath(`/image-editor/${design.id}`));
			refreshAfterDenial(design.denied);
		} catch (cause) {
			error = imageEditorErrorMessage(cause) ?? m.image_editor_media_open_failed();
		} finally {
			creating = '';
		}
	}

	function requestDelete(design: { id: string }, designWorkspaceID = ''): void {
		pendingDelete = { id: design.id, workspaceID: designWorkspaceID };
		deleteReturnFocus = recentDesigns.length > 1 ? recentHeading : pageHeading;
		deleteDialogOpen = true;
	}

	async function deleteDesign(): Promise<DestructiveActionOutcome> {
		if (!pendingDelete) return { ok: false };
		const target = pendingDelete;
		if (target.workspaceID) {
			await deleteImageEditorDesign(target.workspaceID, target.id);
			if (workspaceID === target.workspaceID) await reloadTrashedDesigns();
		} else {
			await deleteGuestImageEditorDesign(target.id);
			recentDesigns = recentDesigns.filter((design) => design.id !== target.id);
		}
		pendingDelete = null;
		showToast(
			target.workspaceID ? m.image_editor_design_deleted() : m.image_editor_public_deleted(),
			'success'
		);
		return { ok: true };
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.image_editor_public_meta_title())}</title>
	<meta name="description" content={m.image_editor_public_meta_description()} />
	<link rel="canonical" href="https://app.openpo.st/image-editor" />
	<meta property="og:site_name" content="OpenPost" />
	<meta property="og:type" content="website" />
	<meta property="og:title" content="Free social media image editor - OpenPost Image Editor" />
	<meta
		property="og:description"
		content="Create posts, carousel pages, Story slides, and thumbnails in your browser."
	/>
	<meta property="og:url" content="https://app.openpo.st/image-editor" />
	<meta property="og:image" content="https://app.openpo.st/og/app-image-editor.png" />
	<meta property="og:image:secure_url" content="https://app.openpo.st/og/app-image-editor.png" />
	<meta property="og:image:type" content="image/png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta property="og:image:alt" content="Image Editor OpenPost editor social preview." />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content="Free social media image editor - OpenPost Image Editor" />
	<meta
		name="twitter:description"
		content="Create posts, carousel pages, Story slides, and thumbnails in your browser."
	/>
	<meta name="twitter:image" content="https://app.openpo.st/og/app-image-editor.png" />
	<meta name="twitter:image:alt" content="Image Editor OpenPost editor social preview." />
</svelte:head>

<div class="image-editor-theme min-h-dvh bg-background text-foreground">
	{#snippet savedDesigns()}
		{#if !noDesigns && (recentDesigns.length > 0 || workspaceID || localLoading || localLoadError)}
			<section class="mt-10" aria-labelledby="recent-designs-heading">
				<div class="mb-3 flex items-end justify-between gap-4">
					<div>
						<h2
							bind:this={recentHeading}
							id="recent-designs-heading"
							data-slot="section-heading"
							data-size="section"
							tabindex="-1"
							class="text-base leading-6 font-semibold outline-none"
						>
							{m.common_your_designs()}
						</h2>
					</div>
				</div>
				{#if localLoadError}
					<div class="mb-3" role="alert">
						<p class="text-sm text-destructive">{m.video_editor_local_only()}: {localLoadError}</p>
						<Button variant="ghost" onclick={() => void loadLocalDesigns()}>
							{m.common_retry()}
						</Button>
					</div>
				{/if}
				{#if (localLoading || (workspaceID && cloudDesignsQuery.isPending)) && cloudDesigns.length + recentDesigns.length === 0}
					<PageLoading layout="gallery" items={4} label={m.common_loading()} />
				{/if}
				<div class="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
					{#each cloudDesigns as design (design.id)}
						<ImageEditorDesignCard
							href={resolveAppPath(`/image-editor/${design.id}`)}
							title={design.title}
							storage="cloud"
							pageCount={design.page_count}
							width={design.width_px}
							height={design.height_px}
							updatedAt={design.updated_at}
							previewMediaID={design.cover_preview_media_id}
							cloudDesign={{ workspaceID, id: design.id }}
							deleteLabel={m.image_editor_public_delete_design({ title: design.title })}
							ondelete={!cloudBlock ? () => requestDelete(design, workspaceID) : undefined}
						/>
					{/each}

					{#each recentDesigns as design (design.id)}
						<ImageEditorDesignCard
							href={resolveAppPath(`/image-editor/${design.id}`)}
							title={design.document.title}
							storage="local"
							pageCount={design.document.pages.length}
							width={design.document.width_px}
							height={design.document.height_px}
							updatedAt={design.updated_at}
							document={design.document}
							deleteLabel={m.image_editor_public_delete_design({ title: design.document.title })}
							ondelete={() => requestDelete(design)}
						/>
					{/each}
				</div>

				{#if workspaceID && cloudDesignsQuery.isError}
					<div class="mt-3" role="alert">
						<p class="text-sm text-destructive">{m.image_editor_cloud_designs_load_failed()}</p>
						<Button variant="ghost" onclick={() => cloudDesignsQuery.refetch()}>
							{m.common_retry()}
						</Button>
					</div>
				{/if}
				{#if cloudDesignsQuery.hasNextPage || recentDesigns.length === localLimit}
					<Button
						class="mt-4"
						variant="outline"
						disabled={cloudDesignsQuery.isFetchingNextPage || localLoading}
						onclick={() => {
							if (cloudDesignsQuery.hasNextPage) void cloudDesignsQuery.fetchNextPage();
							localLimit += 12;
							void loadLocalDesigns();
						}}
					>
						{m.editors_load_more_designs()}
					</Button>
				{/if}
			</section>
		{/if}
	{/snippet}

	<EditorStart title={m.editor_start_image_title()} bind:heading={pageHeading}>
		{#snippet back()}
			{#if authState.isAuthenticated}
				<Button href={resolveAppPath('/studio')} variant="ghost" size="sm" class="text-foreground">
					<ThemeIcon role="chevron-left" class="size-4" />
					<span class="hidden sm:inline">{m.editor_back_to_studio()}</span>
					<span class="sr-only sm:hidden">{m.editor_back_to_studio()}</span>
				</Button>
			{:else}
				<Button href="/login?redirect=%2Fimage-editor" variant="ghost" size="sm">
					{m.common_sign_in()}
				</Button>
			{/if}
		{/snippet}
		{#snippet actions()}
			{#if workspaceID && !cloudBlock}
				<AppSelect
					value={storageMode}
					ariaLabel={m.editor_storage_destination()}
					onValueChange={(value) => (storageChoice = value as 'cloud' | 'local')}
					options={[
						{ value: 'cloud', label: m.common_openpost_cloud() },
						{ value: 'local', label: m.common_this_device() }
					]}
					class="w-40 text-sm"
				/>
			{/if}
			<Button
				variant="outline"
				onclick={() => blankPreset && startPreset(blankPreset)}
				disabled={Boolean(creating) || !enabled || !blankPreset}
			>
				{#if creating === blankPreset?.key}
					<ProtectedIcon icon="loading" class="animate-spin motion-reduce:animate-none" />
				{:else}
					<ThemeIcon role="add" />
				{/if}
				{m.common_new_design()}
			</Button>
			<Button
				variant="outline"
				onclick={() => fileInput?.click()}
				disabled={Boolean(creating) || !enabled}
			>
				<ThemeIcon role="image-add" />{m.image_editor_public_open_image()}
			</Button>
			<Input
				bind:ref={fileInput}
				type="file"
				accept="image/png,image/jpeg,image/webp,image/gif"
				aria-label={m.image_editor_public_open_image()}
				class="hidden"
				onchange={() => void openImage()}
			/>
		{/snippet}
		{#if cloudBlock}
			<LocalDesignsNotice block={cloudBlock} redirect="/image-editor" class="mb-6 max-w-3xl" />
		{/if}
		<EditorChatStart
			{workspaceID}
			kind="image"
			busy={Boolean(creating) || !enabled}
			onstart={startDescribed}
		/>

		{#if error}
			<InlineNotice tone="error" message={error} class="mt-6 max-w-3xl" />
		{/if}

		{#if loading}
			<div>
				<PageLoading layout="gallery" label={m.image_editor_load()} items={8} />
			</div>
			{@render savedDesigns()}
		{:else if loadError}
			<InlineNotice tone="error" message={loadError} class="mt-10 max-w-3xl">
				{#snippet actions()}
					<Button size="sm" onclick={() => void retryLoad()}>{m.common_retry()}</Button>
				{/snippet}
			</InlineNotice>
			{@render savedDesigns()}
		{:else if !enabled}
			<div class="mt-10 max-w-xl rounded-xl border bg-card p-6">
				<ThemeIcon role="appearance" class="size-7 text-muted-foreground" />
				<h2 class="mt-4 text-lg font-semibold">{m.image_editor_not_enabled()}</h2>
			</div>
			{@render savedDesigns()}
		{:else}
			{#if backgroundLoadError}
				<InlineNotice tone="warning" message={backgroundLoadError} class="mt-10 max-w-3xl">
					{#snippet actions()}
						<Button size="sm" variant="outline" onclick={() => void retryLoad()}>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}
			<ImageEditorStartSections
				recent={savedDesigns}
				{presets}
				{templates}
				{workspaceTemplates}
				workspaceTemplatesPending={Boolean(workspaceID) && workspaceTemplatesQuery.isPending}
				workspaceTemplatesFailed={Boolean(workspaceID) && workspaceTemplatesQuery.isError}
				onRetryWorkspaceTemplates={() => void workspaceTemplatesQuery.refetch()}
				{creating}
				onPreset={(preset) => void startPreset(preset)}
				onCustom={(width, height) => void startCustom(width, height)}
				onTemplate={(template) => void startTemplate(template)}
			/>

			{#if storageMode === 'local' && !cloudBlock}
				<p class="mt-10 text-sm text-muted-foreground">
					{m.image_editor_public_storage_local()}
				</p>
			{/if}
		{/if}
		{#if workspaceID}
			<section class="mt-10 mb-10" aria-label={m.common_trash()}>
				<Button
					variant="ghost"
					size="sm"
					class="-ms-2"
					aria-expanded={trashOpen}
					onclick={() => (trashOpen = !trashOpen)}
				>
					<ThemeIcon
						role="chevron-right"
						class="size-4 transition-transform motion-reduce:transition-none {trashOpen
							? 'rotate-90'
							: ''}"
					/>
					{m.common_trash()}
				</Button>
				{#if trashOpen}
					{#if trashedDesigns.length === 0 && trashedDesignsQuery.isSuccess}
						<p class="mt-1 text-sm text-muted-foreground">{m.common_trash_is_empty()}</p>
					{/if}
					{#if trashedDesignsQuery.isPending}
						<p role="status" class="mt-3 text-sm text-muted-foreground">
							{m.common_loading()}
						</p>
					{/if}
					{#if trashedDesignsQuery.isError}
						<InlineNotice tone="error" message={m.image_editor_trash_load_failed()}>
							{#snippet actions()}
								<Button variant="outline" onclick={() => void trashedDesignsQuery.refetch()}>
									{m.common_retry()}
								</Button>
							{/snippet}
						</InlineNotice>
					{/if}
					<div class="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
						{#each trashedDesigns as design (design.id)}
							<div class="flex min-w-0 items-center gap-3 rounded-xl border bg-card p-3">
								<p class="min-w-0 flex-1 text-sm font-medium break-words">{design.title}</p>
								{#if !cloudBlock}
									<Button
										variant="outline"
										disabled={Boolean(restoring)}
										onclick={() => void restoreDesign(design.id)}
									>
										{m.common_restore()}
									</Button>
								{/if}
							</div>
						{/each}
					</div>
					{#if trashedDesignsQuery.hasNextPage}
						<Button
							class="mt-3"
							variant="outline"
							disabled={trashedDesignsQuery.isFetchingNextPage}
							onclick={() => void trashedDesignsQuery.fetchNextPage()}
						>
							{m.editors_load_more_designs()}
						</Button>
					{/if}
				{/if}
			</section>
		{/if}
	</EditorStart>
</div>

<DestructiveConfirmDialog
	bind:open={deleteDialogOpen}
	title={pendingDelete?.workspaceID
		? m.image_editor_design_delete_title()
		: m.image_editor_public_delete_title()}
	description={pendingDelete?.workspaceID
		? m.image_editor_design_delete_body()
		: m.image_editor_public_delete_description()}
	onConfirm={deleteDesign}
	returnFocus={deleteReturnFocus}
/>
