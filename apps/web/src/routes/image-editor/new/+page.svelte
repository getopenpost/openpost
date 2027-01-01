<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { untrack } from 'svelte';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { captureTelemetryEvent } from '@openpost/telemetry';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { page } from '$app/state';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		createImageEditorDesign,
		instantiateImageEditorTemplate,
		type CreateImageEditorDesignInput
	} from '#lib/image-editor/api.ts';
	import {
		cloudCreationBlock,
		type CloudCreationDenied,
		refreshAfterDenial
	} from '#lib/cloud-creation.ts';
	import { createDesignOrLocal, customImageEditorPreset } from '#lib/image-editor/create-design.ts';
	import {
		createGuestImageEditorDesign,
		createGuestImageEditorDesignFromImage,
		createGuestImageEditorDesignFromTemplate,
		isLocalImageEditorDesignID
	} from '#lib/image-editor/local-persistence.ts';
	import { imageEditorTemplateName } from '#lib/image-editor/template-name.ts';
	import { loadWorkspaceMediaFile } from '#lib/video-editor/media/workspace-source.ts';
	import { queryImageEditorConfig, queryImageEditorTemplates } from '#lib/query/image-editor.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { imageEditorQueryKeys, type ImageEditorConfig } from '@openpost/query-catalog';
	import type { ImageEditorPreset, ImageEditorTemplate } from '#lib/image-editor/types.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { startImageEditorMetric } from '#lib/image-editor/telemetry.ts';
	import EditorStart from '#lib/components/editor-start.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import ImageEditorStartSections from '#lib/image-editor/components/image-editor-start-sections.svelte';
	import LocalDesignsNotice from '#lib/image-editor/components/local-designs-notice.svelte';
	import ImageEditorDesignCard from '#lib/image-editor/components/image-editor-design-card.svelte';
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { imageEditorDesignCatalogQueryOptions } from '@openpost/query-catalog';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { editorHandoffReturnURL } from '#lib/editor-handoff.ts';

	import { fitSourceSize } from '#lib/image-editor/page-dimensions.ts';

	interface CreationView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceID: string;
	}

	let loading = $state(true);
	let refreshing = $state(false);
	let configReady = $state(false);
	let templatesReady = $state(false);
	let templatesWorkspaceID = $state('');
	let loadError = $state('');
	let backgroundError = $state('');
	let creating = $state('');
	let error = $state('');
	let enabled = $state(true);
	let presets = $state<ImageEditorPreset[]>([]);
	let templates = $state.raw<ImageEditorTemplate[]>([]);
	let cloudDenied = $state.raw<CloudCreationDenied>();
	const cloudBlock = $derived(cloudCreationBlock(workspaceCtx.currentWorkspace, cloudDenied));
	const workspaceSettled = $derived(
		!workspaceCtx.loading || Boolean(workspaceCtx.currentWorkspace)
	);
	let creationSequence = 0;
	let loadSequence = 0;
	let sourceURL = '';
	let sourceWorkspace = '';
	let workspaceID = $derived(
		page.url.searchParams.get('workspace') || workspaceCtx.currentWorkspace?.id || ''
	);
	let returnToken = $derived(page.url.searchParams.get('return_token') || '');
	let sourceMediaID = $derived(page.url.searchParams.get('source_media') || '');
	let sourceName = $derived(page.url.searchParams.get('source_name') || '');
	let sourceWidth = $derived(Number(page.url.searchParams.get('width') || 0));
	let sourceHeight = $derived(Number(page.url.searchParams.get('height') || 0));
	let initialAction = $derived(page.url.searchParams.get('action') || '');
	let workspaceTemplates = $derived(templates.filter((template) => !template.built_in));
	let starterTemplates = $derived(templates.filter((template) => template.built_in));
	let usableContent = $derived(
		configReady &&
			(!enabled || (Boolean(workspaceID) && templatesReady && templatesWorkspaceID === workspaceID))
	);

	function captureCreationView(): CreationView {
		return {
			session: captureQueryMutationSession(),
			sequence: ++creationSequence,
			workspaceID
		};
	}

	function creationViewIsCurrent(view: CreationView): boolean {
		return (
			view.sequence === creationSequence &&
			view.workspaceID === workspaceID &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	$effect(() => {
		if (sourceURL !== page.url.href) {
			sourceURL = page.url.href;
			sourceWorkspace = '';
		}
		const workspace = workspaceID;
		if (workspace && !sourceWorkspace) sourceWorkspace = workspace;
		creating = '';
		untrack(() => void initialize());
		return () => {
			loadSequence++;
			creationSequence++;
		};
	});

	async function initialize(): Promise<void> {
		const request = ++loadSequence;
		const current = () => request === loadSequence;
		if (templatesWorkspaceID !== workspaceID) {
			templates = [];
			templatesReady = false;
		}
		hydrateCachedState(workspaceID);
		loading = !usableContent;
		refreshing = usableContent;
		loadError = '';
		backgroundError = '';
		error = '';
		const finishMetric = startImageEditorMetric('document_load');
		let loadFailed = false;
		try {
			if (!workspaceID || workspaceCtx.currentWorkspace?.id !== workspaceID) {
				await workspaceCtx.initialize(page.url.searchParams.get('workspace') || undefined, {
					selectionIsCurrent: current
				});
			}
			if (!current()) return;
			const requestedWorkspaceID = workspaceID;
			if (!requestedWorkspaceID || requestedWorkspaceID !== workspaceCtx.currentWorkspace?.id)
				throw new Error(m.image_editor_open_failed());
			const [configResult, templatesResult] = await Promise.allSettled([
				queryImageEditorConfig(),
				queryImageEditorTemplates(requestedWorkspaceID)
			]);
			if (!current() || workspaceCtx.currentWorkspace?.id !== requestedWorkspaceID) return;
			applyResults(configResult, templatesResult, requestedWorkspaceID);
			loading = false;
			refreshing = true;
			if (enabled && sourceWorkspace === requestedWorkspaceID) await createRequestedDesign();
		} catch (cause) {
			if (!current()) return;
			loadFailed = true;
			const message = toUserMessage(cause, m.image_editor_open_failed());
			if (usableContent) backgroundError = message;
			else loadError = message;
		} finally {
			finishMetric(loadFailed ? 'error' : 'success');
			if (current()) {
				loading = false;
				refreshing = false;
			}
		}
	}

	function applyResults(
		configResult: PromiseSettledResult<ImageEditorConfig>,
		templatesResult: PromiseSettledResult<ImageEditorTemplate[]>,
		requestedWorkspaceID: string
	) {
		let failure: unknown;
		if (configResult.status === 'fulfilled') {
			applyConfig(configResult.value);
		} else {
			failure = configResult.reason;
		}
		if (templatesResult.status === 'fulfilled') {
			templates = templatesResult.value;
			templatesReady = true;
			templatesWorkspaceID = requestedWorkspaceID;
		} else if (configResult.status !== 'fulfilled' || configResult.value.enabled) {
			failure ??= templatesResult.reason;
		}
		if (failure) throw failure;
	}

	async function createRequestedDesign() {
		if (sourceMediaID) {
			await createFromSource();
			return;
		}
		const requestedTemplate = page.url.searchParams.get('template');
		const template = templates.find((candidate) => candidate.id === requestedTemplate);
		if (template) {
			await createTemplate(template);
			return;
		}
		const requestedPreset = page.url.searchParams.get('preset');
		if (requestedPreset && presets.some((preset) => preset.key === requestedPreset)) {
			await createPreset(requestedPreset);
		}
	}

	function hydrateCachedState(requestedWorkspaceID: string): void {
		const config = queryClient.getQueryData<ImageEditorConfig>(imageEditorQueryKeys.config());
		if (config) applyConfig(config);
		if (!requestedWorkspaceID || !config?.enabled) return;
		const cachedTemplates = queryClient.getQueryData<ImageEditorTemplate[]>(
			imageEditorQueryKeys.templates(requestedWorkspaceID)
		);
		if (cachedTemplates) {
			templates = cachedTemplates;
			templatesReady = true;
			templatesWorkspaceID = requestedWorkspaceID;
		}
	}

	function applyConfig(config: ImageEditorConfig): void {
		enabled = config.enabled;
		presets = config.presets;
		if (!config.enabled) templates = [];
		configReady = true;
	}

	async function createPreset(key: string, customWidth = 1080, customHeight = 1080): Promise<void> {
		if (!workspaceSettled || !workspaceID || creating) return;
		const view = captureCreationView();
		creating = key;
		error = '';
		try {
			const input: CreateImageEditorDesignInput = {
				title: m.image_editor_untitled_design(),
				preset_key: key
			};
			if (key === 'custom') {
				input.width_px = customWidth;
				input.height_px = customHeight;
			}
			const design = await createDesignOrLocal(
				cloudBlock ? '' : view.workspaceID,
				() => createImageEditorDesign(view.workspaceID, input),
				() =>
					createGuestImageEditorDesign(
						presets.find((preset) => preset.key === key) ??
							customImageEditorPreset(customWidth, customHeight),
						m.image_editor_untitled_design()
					)
			);
			if (!creationViewIsCurrent(view)) return;
			captureTelemetryEvent('image design created', {
				source: key === 'custom' ? 'custom' : 'preset'
			});
			await openDesign(design.id, design.denied);
		} catch (cause) {
			if (!creationViewIsCurrent(view)) return;
			error = toUserMessage(cause, m.image_editor_create_failed());
		} finally {
			if (view.sequence === creationSequence) creating = '';
		}
	}

	async function createTemplate(template: ImageEditorTemplate): Promise<void> {
		if (!workspaceSettled || !workspaceID || creating) return;
		const view = captureCreationView();
		creating = template.id;
		error = '';
		try {
			const design = await createDesignOrLocal(
				cloudBlock ? '' : view.workspaceID,
				() => instantiateImageEditorTemplate(template.id, view.workspaceID),
				() => createGuestImageEditorDesignFromTemplate(template, imageEditorTemplateName(template))
			);
			if (!creationViewIsCurrent(view)) return;
			captureTelemetryEvent('image design created', { source: 'template' });
			await openDesign(design.id, design.denied);
		} catch (cause) {
			if (!creationViewIsCurrent(view)) return;
			error = toUserMessage(cause, m.image_editor_template_use_failed());
		} finally {
			if (view.sequence === creationSequence) creating = '';
		}
	}

	async function createFromSource(): Promise<void> {
		if (!workspaceSettled || !workspaceID || creating) return;
		const view = captureCreationView();
		creating = 'source-media';
		const sourceSize = fitSourceSize(sourceWidth, sourceHeight);
		try {
			const title = sourceName
				? m.image_editor_image_edit_title({ name: sourceName.replace(/\.[^.]+$/, '') })
				: m.image_editor_media_edit_title();
			let localMediaID = '';
			const design = await createDesignOrLocal(
				cloudBlock ? '' : view.workspaceID,
				() =>
					createImageEditorDesign(view.workspaceID, {
						title,
						preset_key: 'custom',
						width_px: sourceSize.width,
						height_px: sourceSize.height,
						source_media_id: sourceMediaID
					}),
				async () => {
					const local = await createGuestImageEditorDesignFromImage(
						await loadWorkspaceMediaFile(view.workspaceID, sourceMediaID),
						title
					);
					localMediaID = local.document.pages[0]?.layers[0]?.image?.media_id ?? '';
					return local;
				}
			);
			if (!creationViewIsCurrent(view)) return;
			captureTelemetryEvent('image design created', { source: 'media' });
			await openDesign(design.id, design.denied, localMediaID);
		} catch (cause) {
			if (!creationViewIsCurrent(view)) return;
			error = toUserMessage(cause, m.image_editor_media_open_failed());
		} finally {
			if (view.sequence === creationSequence) creating = '';
		}
	}

	function designPath(id: string, localMediaID = ''): string {
		const local = isLocalImageEditorDesignID(id);
		const source = local ? localMediaID : sourceMediaID;
		const query = new URLSearchParams();
		// Only a design in the workspace can be attached to the post that asked for it.
		if (returnToken && !local) query.set('return_token', returnToken);
		if (initialAction) query.set('action', initialAction);
		if (source) query.set('source_media', source);
		const suffix = query.size > 0 ? `?${query.toString()}` : '';
		return resolveAppPath(`/image-editor/${id}${suffix}`);
	}

	async function openDesign(
		id: string,
		denied: CloudCreationDenied | undefined,
		localMediaID = ''
	): Promise<void> {
		cloudDenied = denied ?? cloudDenied;
		await goto(designPath(id, localMediaID), { replaceState: true });
		refreshAfterDenial(denied);
	}

	// Saved designs open with the same return token, so an existing design can be attached too.
	const recentDesignsQuery = createInfiniteQuery(() =>
		imageEditorDesignCatalogQueryOptions<WebImageEditorQueryData>(
			imageEditorQueryAPI,
			workspaceID,
			{ limit: 8 }
		)
	);

	const recentDesigns = $derived(
		workspaceID ? (recentDesignsQuery.data?.pages[0]?.designs ?? []) : []
	);

	function goBack(): void {
		if (returnToken) {
			const returnURL = editorHandoffReturnURL(returnToken, 'image', 'cancelled');
			if (returnURL) {
				void goto(resolveAppPath(returnURL));
				return;
			}
		}
		if (history.length > 1) history.back();
		else void goto(resolveAppPath('/media'));
	}
</script>

<svelte:head>
	<title>{m.common_new_design()} · {appBranding.title(m.image_editor_title())}</title>
	<meta
		name="description"
		content="Create posts, carousel pages, Story slides, and thumbnails in your browser."
	/>
	<link rel="canonical" href="https://app.openpo.st/image-editor/new" />
	<meta property="og:site_name" content="OpenPost" />
	<meta property="og:type" content="website" />

	<meta property="og:title" content="Free social media image editor - OpenPost Image Editor" />

	<meta
		property="og:description"
		content="Create posts, carousel pages, Story slides, and thumbnails in your browser."
	/>
	<meta property="og:url" content="https://app.openpo.st/image-editor/new" />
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

<div class="image-editor-theme min-h-dvh bg-background">
	{#snippet savedDesigns()}
		{#if recentDesigns.length > 0}
			<section class="mt-10" aria-labelledby="recent-designs-heading">
				<SectionHeading level={2} size="section" id="recent-designs-heading" class="mb-3">
					{m.common_your_designs()}
				</SectionHeading>
				<div class="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
					{#each recentDesigns as design (design.id)}
						<ImageEditorDesignCard
							href={designPath(design.id)}
							title={design.title}
							storage="cloud"
							pageCount={design.page_count}
							width={design.width_px}
							height={design.height_px}
							updatedAt={design.updated_at}
							previewMediaID={design.cover_preview_media_id}
							cloudDesign={{ workspaceID, id: design.id }}
						/>
					{/each}
				</div>
			</section>
		{/if}
	{/snippet}

	<EditorStart title={m.editor_start_image_title()}>
		{#snippet back()}
			<Button variant="ghost" size="sm" class="text-foreground" onclick={goBack}>
				<ThemeIcon role="arrow-left" />
				<span class="hidden sm:inline">
					{returnToken ? m.editor_back_to_post() : m.common_back()}
				</span>
				<span class="sr-only sm:hidden">
					{returnToken ? m.editor_back_to_post() : m.common_back()}
				</span>
			</Button>
		{/snippet}
		{#snippet actions()}
			<Button
				variant="outline"
				onclick={() => void createPreset('instagram-square')}
				disabled={Boolean(creating) || loading || !enabled || !workspaceID}
			>
				{#if creating === 'instagram-square'}
					<ProtectedIcon icon="loading" class="animate-spin motion-reduce:animate-none" />
				{:else}
					<ThemeIcon role="add" />
				{/if}
				{m.common_new_design()}
			</Button>
		{/snippet}

		{#if !workspaceSettled || (loading && !usableContent)}
			<div class="min-h-[60dvh]">
				<PageLoading layout="sections" label={m.image_editor_load()} items={4} />
			</div>
		{:else if loadError && !usableContent}
			<div class="mx-auto flex min-h-[60dvh] max-w-xl items-center">
				<InlineNotice tone="error" message={loadError} class="w-full">
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={initialize}>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			</div>
		{:else if !enabled}
			{#if backgroundError}
				<InlineNotice tone="warning" message={backgroundError} class="mx-auto mb-5 max-w-lg">
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={initialize}>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}
			<div class="mx-auto max-w-lg rounded-2xl border bg-card p-8 text-center">
				<ThemeIcon role="appearance" class="mx-auto mb-4 size-8 text-muted-foreground" />
				<h2 class="text-xl font-semibold">{m.image_editor_not_enabled()}</h2>
				<Button class="mt-5" onclick={() => goto(resolveAppPath('/media'))}>
					{m.image_editor_return_media()}
				</Button>
			</div>
		{:else}
			{#if refreshing}
				<span class="sr-only" role="status">{m.image_editor_load()}</span>
			{/if}
			{#if backgroundError}
				<InlineNotice
					tone="warning"
					message={backgroundError}
					class="mb-5"
					dismissLabel={m.common_close()}
					onDismiss={() => (backgroundError = '')}
				>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={initialize}>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}
			{#if error}
				<InlineNotice
					tone="error"
					message={error}
					class="mb-5"
					dismissLabel={m.common_close()}
					onDismiss={() => (error = '')}
				/>
			{/if}

			{#if cloudBlock}
				<LocalDesignsNotice
					block={cloudBlock}
					redirect={`${page.url.pathname}${page.url.search}`}
					class="mb-5"
				/>
			{/if}

			<ImageEditorStartSections
				{presets}
				templates={starterTemplates}
				{workspaceTemplates}
				recent={savedDesigns}
				{creating}
				onPreset={(preset) => void createPreset(preset.key)}
				onCustom={(width, height) => void createPreset('custom', width, height)}
				onTemplate={(template) => void createTemplate(template)}
			/>
		{/if}
	</EditorStart>
</div>
