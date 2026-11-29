<script lang="ts">
	import { appBranding } from '$lib/app-branding.svelte';
	import { onMount } from 'svelte';
	import { ThemeIcon, ProtectedIcon } from '$lib/themes/icons';
	import { captureTelemetryEvent } from '@openpost/telemetry';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '$lib/app-path';
	import { page } from '$app/stores';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import {
		createImageEditorDesign,
		instantiateImageEditorTemplate,
		type CreateImageEditorDesignInput
	} from '$lib/image-editor/api';
	import { queryImageEditorConfig, queryImageEditorTemplates } from '$lib/query/image-editor';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		type QueryMutationSession
	} from '$lib/query/authorization-boundary';
	import { queryClient } from '$lib/query/client';
	import { imageEditorQueryKeys, type ImageEditorConfig } from '@openpost/query-catalog';
	import type { ImageEditorPreset, ImageEditorTemplate } from '$lib/image-editor/types';
	import InlineNotice from '$lib/components/inline-notice.svelte';
	import PageLoading from '$lib/components/page-loading.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { m } from '$lib/paraglide/messages';
	import { startImageEditorMetric } from '$lib/image-editor/telemetry';
	import EditorStart from '$lib/components/editor-start.svelte';
	import EditorFormatButton from '$lib/components/editor-format-button.svelte';
	import { Disclosure } from '$lib/components/editor-density';
	import SectionHeading from '$lib/components/section-heading.svelte';
	import TemplatePreview from '$lib/image-editor/components/template-preview.svelte';
	import ImageEditorDesignCard from '$lib/image-editor/components/image-editor-design-card.svelte';
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { imageEditorDesignCatalogQueryOptions } from '@openpost/query-catalog';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '$lib/query/image-editor';
	import { editorHandoffReturnURL } from '$lib/editor-handoff';

	interface ImageEditorSize {
		width: number;
		height: number;
	}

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
	let showAllTemplates = $state(false);
	let templateSearch = $state('');
	let customWidth = $state(1080);
	let customHeight = $state(1080);
	let creationSequence = 0;
	let workspaceID = $derived(
		$page.url.searchParams.get('workspace') || workspaceCtx.currentWorkspace?.id || ''
	);
	let returnToken = $derived($page.url.searchParams.get('return_token') || '');
	let sourceMediaID = $derived($page.url.searchParams.get('source_media') || '');
	let sourceName = $derived($page.url.searchParams.get('source_name') || '');
	let sourceWidth = $derived(Number($page.url.searchParams.get('width') || 0));
	let sourceHeight = $derived(Number($page.url.searchParams.get('height') || 0));
	let initialAction = $derived($page.url.searchParams.get('action') || '');
	const featuredTemplateIDs = new Set([
		'builtin-quick-announcement',
		'builtin-photo-caption',
		'builtin-quote-card',
		'builtin-how-to-carousel',
		'builtin-story-prompt',
		'builtin-linkedin-insight'
	]);
	let featuredTemplates = $derived(
		templates.filter((template) => template.built_in && featuredTemplateIDs.has(template.id))
	);
	let normalizedTemplateSearch = $derived(templateSearch.trim().toLocaleLowerCase());
	let workspaceTemplates = $derived(
		templates.filter(
			(template) => !template.built_in && templateMatchesSearch(template, normalizedTemplateSearch)
		)
	);
	let starterTemplates = $derived(
		templates.filter(
			(template) => template.built_in && templateMatchesSearch(template, normalizedTemplateSearch)
		)
	);
	let visibleStarterTemplates = $derived(
		normalizedTemplateSearch || showAllTemplates
			? starterTemplates
			: featuredTemplates.filter((template) =>
					templateMatchesSearch(template, normalizedTemplateSearch)
				)
	);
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

	onMount(() => {
		void initialize();
	});

	async function initialize(): Promise<void> {
		hydrateCachedState(workspaceID);
		loading = !usableContent;
		refreshing = usableContent;
		loadError = '';
		backgroundError = '';
		error = '';
		const finishMetric = startImageEditorMetric('document_load');
		let loadFailed = false;
		try {
			const configPromise = queryImageEditorConfig();
			await workspaceCtx.initialize($page.url.searchParams.get('workspace') || undefined);
			const requestedWorkspaceID = workspaceID;
			if (!requestedWorkspaceID) throw new Error(m.image_editor_open_failed());
			hydrateCachedState(requestedWorkspaceID);
			loading = !usableContent;
			refreshing = usableContent;
			const templatesPromise = queryImageEditorTemplates(requestedWorkspaceID);
			const [configResult, templatesResult] = await Promise.allSettled([
				configPromise,
				templatesPromise
			]);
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
			if (failure) {
				loadFailed = true;
				const message = failure instanceof Error ? failure.message : m.image_editor_open_failed();
				if (usableContent) backgroundError = message;
				else loadError = message;
				return;
			}
			loading = false;
			refreshing = true;
			if (sourceMediaID && workspaceID && enabled) {
				await createFromSource();
				return;
			}
			const requestedTemplate = $page.url.searchParams.get('template');
			const template = templates.find((candidate) => candidate.id === requestedTemplate);
			if (template) {
				await createTemplate(template);
				return;
			}
			const requestedPreset = $page.url.searchParams.get('preset');
			if (requestedPreset && presets.some((preset) => preset.key === requestedPreset)) {
				await createPreset(requestedPreset);
			}
		} catch (cause) {
			loadFailed = true;
			const message = cause instanceof Error ? cause.message : m.image_editor_open_failed();
			if (usableContent) backgroundError = message;
			else loadError = message;
		} finally {
			finishMetric(loadFailed ? 'error' : 'success');
			loading = false;
			refreshing = false;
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

	async function createPreset(key: string): Promise<void> {
		if (!workspaceID || creating) return;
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
			const design = await createImageEditorDesign(view.workspaceID, input);
			if (!creationViewIsCurrent(view)) return;
			captureTelemetryEvent('image design created', {
				source: key === 'custom' ? 'custom' : 'preset'
			});
			await openDesign(design.id);
		} catch (cause) {
			if (!creationViewIsCurrent(view)) return;
			error = cause instanceof Error ? cause.message : m.image_editor_create_failed();
		} finally {
			if (view.sequence === creationSequence) creating = '';
		}
	}

	async function createTemplate(template: ImageEditorTemplate): Promise<void> {
		if (!workspaceID || creating) return;
		const view = captureCreationView();
		creating = template.id;
		error = '';
		try {
			const design = await instantiateImageEditorTemplate(template.id, view.workspaceID);
			if (!creationViewIsCurrent(view)) return;
			captureTelemetryEvent('image design created', { source: 'template' });
			await openDesign(design.id);
		} catch (cause) {
			if (!creationViewIsCurrent(view)) return;
			error = cause instanceof Error ? cause.message : m.image_editor_template_use_failed();
		} finally {
			if (view.sequence === creationSequence) creating = '';
		}
	}

	async function createFromSource(): Promise<void> {
		if (!workspaceID || creating) return;
		const view = captureCreationView();
		creating = 'source-media';
		const sourceSize = fitSourceSize(sourceWidth, sourceHeight);
		try {
			const design = await createImageEditorDesign(view.workspaceID, {
				title: sourceName
					? m.image_editor_image_edit_title({ name: sourceName.replace(/\.[^.]+$/, '') })
					: m.image_editor_media_edit_title(),
				preset_key: 'custom',
				width_px: sourceSize.width,
				height_px: sourceSize.height,
				source_media_id: sourceMediaID
			});
			if (!creationViewIsCurrent(view)) return;
			captureTelemetryEvent('image design created', { source: 'media' });
			await openDesign(design.id);
		} catch (cause) {
			if (!creationViewIsCurrent(view)) return;
			error = cause instanceof Error ? cause.message : m.image_editor_media_open_failed();
		} finally {
			if (view.sequence === creationSequence) creating = '';
		}
	}

	function fitSourceSize(width: number, height: number): ImageEditorSize {
		if (width < 1 || height < 1) return { width: 1080, height: 1080 };
		const scale = Math.min(
			1,
			4096 / width,
			4096 / height,
			Math.sqrt(25_000_000 / (width * height))
		);
		return {
			width: Math.max(64, Math.round(width * scale)),
			height: Math.max(64, Math.round(height * scale))
		};
	}

	function designPath(id: string): string {
		const query = new URLSearchParams();
		if (returnToken) query.set('return_token', returnToken);
		if (initialAction) query.set('action', initialAction);
		const suffix = query.size > 0 ? `?${query.toString()}` : '';
		return resolveAppPath(`/image-editor/${id}${suffix}`);
	}

	async function openDesign(id: string): Promise<void> {
		await goto(designPath(id), { replaceState: true });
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

	function presetName(preset: ImageEditorPreset): string {
		switch (preset.key) {
			case 'instagram-square':
				return m.image_editor_preset_instagram_square();
			case 'instagram-portrait':
				return m.image_editor_preset_instagram_portrait();
			case 'story-reel-slide':
				return m.image_editor_preset_story_slide();
			case 'linkedin-square':
				return m.image_editor_preset_linkedin_square();
			case 'linkedin-landscape':
				return m.image_editor_preset_linkedin_landscape();
			case 'x-landscape':
				return m.image_editor_preset_x_landscape();
			case 'youtube-thumbnail':
				return m.image_editor_preset_youtube_thumbnail();
			default:
				return preset.name;
		}
	}

	function templateName(template: ImageEditorTemplate): string {
		if (!template.built_in) return template.name;
		switch (template.id) {
			case 'builtin-quick-announcement':
				return m.image_editor_template_quick_announcement();
			case 'builtin-quote-card':
				return m.image_editor_template_quote_card();
			case 'builtin-how-to-carousel':
				return m.image_editor_template_how_to_carousel();
			case 'builtin-bold-announcement':
				return m.image_editor_template_bold_announcement();
			case 'builtin-photo-caption':
				return m.image_editor_template_photo_caption();
			case 'builtin-quiet-quote':
				return m.image_editor_template_quiet_quote();
			case 'builtin-carousel-opener':
				return m.image_editor_template_carousel_opener();
			case 'builtin-carousel-step':
				return m.image_editor_template_numbered_steps();
			case 'builtin-story-prompt':
				return m.image_editor_template_story_prompt();
			case 'builtin-story-photo':
				return m.image_editor_template_story_photo();
			case 'builtin-linkedin-insight':
				return m.image_editor_template_linkedin_insight();
			case 'builtin-linkedin-launch':
				return m.image_editor_template_linkedin_launch();
			case 'builtin-x-update':
				return m.image_editor_template_x_update();
			case 'builtin-youtube-focus':
				return m.image_editor_template_youtube_focus();
			case 'builtin-youtube-list':
				return m.image_editor_template_youtube_list();
			default:
				return template.name;
		}
	}

	function templateMatchesSearch(template: ImageEditorTemplate, query: string): boolean {
		if (!query) return true;
		return `${templateName(template)} ${template.category}`.toLocaleLowerCase().includes(query);
	}
</script>

<svelte:head>
	<title>{m.image_editor_new_design()} · {appBranding.title(m.image_editor_title())}</title>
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
	<EditorStart
		title={m.editor_start_image_title()}
		description={m.editor_start_image_description()}
	>
		{#snippet utility()}
			<Button
				variant="ghost"
				size="sm"
				onclick={goBack}
				aria-label={returnToken ? m.editor_back_to_post() : m.common_back()}
			>
				<ThemeIcon role="arrow-left" />{returnToken ? m.editor_back_to_post() : m.common_back()}
			</Button>
		{/snippet}
		{#snippet actions()}
			<Button
				onclick={() => void createPreset('instagram-square')}
				disabled={Boolean(creating) || loading || !enabled || !workspaceID}
			>
				{#if creating === 'instagram-square'}<ProtectedIcon
						icon="loading"
						class="animate-spin motion-reduce:animate-none"
					/>{:else}<ThemeIcon role="add" />{/if}
				{m.editor_start_new_project()}
			</Button>
		{/snippet}

		{#if loading && !usableContent}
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
				<p class="mt-2 text-sm text-muted-foreground">
					{m.image_editor_not_enabled_body()}
				</p>
				<Button class="mt-5" onclick={() => goto(resolveAppPath('/media'))}
					>{m.image_editor_return_media()}</Button
				>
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

			{#if recentDesigns.length > 0}
				<section class="mb-10" aria-labelledby="recent-designs-heading">
					<SectionHeading level={2} size="section" id="recent-designs-heading" class="mb-3">
						{m.media_your_designs()}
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
							/>
						{/each}
					</div>
				</section>
			{/if}

			<section aria-labelledby="preset-heading">
				<SectionHeading level={2} size="section" id="preset-heading" class="mb-3">
					{m.image_editor_choose_format()}
				</SectionHeading>
				<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					{#each presets as preset (preset.key)}
						<EditorFormatButton
							label={presetName(preset)}
							width={preset.width_px}
							height={preset.height_px}
							disabled={Boolean(creating)}
							busy={creating === preset.key}
							onclick={() => void createPreset(preset.key)}
						/>
					{/each}
				</div>
			</section>

			<Disclosure class="mt-4" label={m.image_editor_custom_size()}>
				<section class="pt-3" aria-labelledby="custom-heading">
					<SectionHeading level={2} size="section" id="custom-heading">
						{m.image_editor_custom_size()}
					</SectionHeading>
					<p class="mt-1 text-xs text-muted-foreground">{m.image_editor_custom_limits()}</p>
					<div class="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
						<label class="grid gap-1 text-xs">
							<span>{m.image_editor_width()}</span>
							<Input type="number" min="64" max="4096" bind:value={customWidth} />
						</label>
						<label class="grid gap-1 text-xs">
							<span>{m.image_editor_height()}</span>
							<Input type="number" min="64" max="4096" bind:value={customHeight} />
						</label>
						<Button
							class="self-end"
							onclick={() => createPreset('custom')}
							disabled={Boolean(creating)}
						>
							{m.image_editor_create_custom()}
						</Button>
					</div>
				</section>
			</Disclosure>
			<section class="mt-8 space-y-7" aria-labelledby="templates-heading">
				<div class="mb-3">
					<SectionHeading level={2} size="section" id="templates-heading">
						{m.image_editor_templates()}
					</SectionHeading>
					<div class="relative mt-3 max-w-sm">
						<ThemeIcon
							role="search"
							class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
						/>
						<Input
							bind:value={templateSearch}
							class="ps-9"
							placeholder={m.image_editor_search_templates()}
							aria-label={m.image_editor_search_templates()}
						/>
					</div>
				</div>
				{#if workspaceTemplates.length > 0}
					<section aria-labelledby="workspace-templates-heading">
						<h3 id="workspace-templates-heading" class="text-sm font-semibold">
							{m.image_editor_workspace_templates()}
						</h3>
						<p class="mt-0.5 text-xs text-muted-foreground">
							{m.image_editor_workspace_templates_body()}
						</p>
						<div class="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
							{#each workspaceTemplates as template (template.id)}
								{@render templateCard(template)}
							{/each}
						</div>
					</section>
				{/if}
				{#if visibleStarterTemplates.length > 0}
					<section aria-labelledby="starter-templates-heading">
						<h3 id="starter-templates-heading" class="text-sm font-semibold">
							{m.image_editor_starter_templates()}
						</h3>
						<p class="mt-0.5 text-xs text-muted-foreground">
							{m.image_editor_starter_templates_body()}
						</p>
						<div class="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
							{#each visibleStarterTemplates as template (template.id)}
								{@render templateCard(template)}
							{/each}
						</div>
						{#if !normalizedTemplateSearch && starterTemplates.length > featuredTemplates.length}
							<Button
								class="mt-4"
								variant="outline"
								onclick={() => (showAllTemplates = !showAllTemplates)}
							>
								{showAllTemplates
									? m.image_editor_show_fewer_templates()
									: m.image_editor_show_all_templates({ count: starterTemplates.length })}
							</Button>
						{/if}
					</section>
				{/if}
				{#if normalizedTemplateSearch && workspaceTemplates.length === 0 && visibleStarterTemplates.length === 0}
					<p class="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">
						{m.image_editor_no_templates_found()}
					</p>
				{/if}
			</section>
		{/if}
	</EditorStart>
</div>

{#snippet templateCard(template: ImageEditorTemplate)}
	<button
		type="button"
		aria-label={templateName(template)}
		class="rounded-xl border bg-card p-3 text-start transition-colors hover:border-primary/40 hover:bg-primary/2 focus-visible:ring-2 focus-visible:ring-primary/25 focus-visible:outline-none"
		onclick={() => createTemplate(template)}
		disabled={Boolean(creating)}
	>
		<div class="mb-3 aspect-[4/3] overflow-hidden rounded-lg border">
			<TemplatePreview document={template.document} label={templateName(template)} compact />
		</div>
		<div class="flex items-center gap-2">
			<span class="min-w-0 flex-1 truncate text-sm font-medium">{templateName(template)}</span>
			{#if creating === template.id}<ProtectedIcon
					icon="loading"
					class="size-4 animate-spin motion-reduce:animate-none"
				/>{/if}
		</div>
	</button>
{/snippet}
