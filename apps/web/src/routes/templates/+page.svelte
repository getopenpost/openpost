<!--
	The one home for templates: Image Editor designs, screenshot cards and memes,
	as underline tabs, with your saved screenshots and memes first.
-->
<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onDestroy, untrack } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { SvelteMap } from 'svelte/reactivity';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		imageEditorPublicTemplatesQueryOptions,
		imageEditorTemplatesQueryOptions,
		screenshotTemplateListOptions,
		screenshotTemplateRecipeOptions,
		type ScreenshotDocument
	} from '@openpost/query-catalog';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { Tabs, TabsList, TabsTrigger } from '@openpost/ui/components/tabs';
	import PageContainer from '#lib/components/page-container.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { formatRelativeTime } from '#lib/relative-time.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { createScreenshotDesign, deleteScreenshotDesign } from '#lib/screenshot-templates/api.ts';
	import { screenshotTemplateAPI } from '#lib/query/screenshot-templates.ts';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { refreshAfterDenial } from '#lib/cloud-creation.ts';
	import { instantiateImageEditorTemplate } from '#lib/image-editor/api.ts';
	import { createDesignOrLocal } from '#lib/image-editor/create-design.ts';
	import { imageEditorTemplateName } from '#lib/image-editor/template-name.ts';
	import type { ImageEditorTemplate } from '#lib/image-editor/types.ts';
	import TemplatePreview from '#lib/image-editor/components/template-preview.svelte';
	import { newDocument, templateName, TEMPLATE_IDS } from '#lib/screenshot-templates/document.ts';
	import MemeBrowser from '#lib/meme-generator/browser.svelte';
	import { memeDocument } from '#lib/screenshot-templates/meme.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import DesignPicture from '#lib/screenshot-templates/design-picture.svelte';
	import { previewScreenshot, type ScreenshotPreviewImage } from '#lib/screenshot-templates/api.ts';

	type TemplateKind = 'designs' | 'screenshots' | 'memes';
	const KINDS: readonly TemplateKind[] = ['designs', 'screenshots', 'memes'];

	let disposed = false;
	onDestroy(() => {
		disposed = true;
	});

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const returnToken = $derived(page.url.searchParams.get('return_token') ?? '');
	const mediaID = $derived(page.url.searchParams.get('media') ?? '');
	/** The open tab, from `?type=`; a media recipe opens on screenshots. */
	const kind = $derived.by<TemplateKind>(() => {
		const requested = KINDS.find((candidate) => candidate === page.url.searchParams.get('type'));
		return requested ?? (mediaID || returnToken ? 'screenshots' : 'designs');
	});
	let offset = $derived.by(() => {
		void workspaceId;
		return 0;
	});
	let busy = $state('');
	let error = $state('');
	let deleteID = $state('');
	let deleteOpen = $state(false);
	let showAllDesigns = $state(false);

	const designs = createQuery(() =>
		screenshotTemplateListOptions(screenshotTemplateAPI, workspaceId, offset)
	);
	const recipe = createQuery(() =>
		screenshotTemplateRecipeOptions(screenshotTemplateAPI, workspaceId, mediaID)
	);
	const starterTemplates = createQuery(() =>
		imageEditorPublicTemplatesQueryOptions<WebImageEditorQueryData>(imageEditorQueryAPI)
	);
	const workspaceTemplates = createQuery(() =>
		imageEditorTemplatesQueryOptions<WebImageEditorQueryData>(imageEditorQueryAPI, workspaceId)
	);
	const designTemplates = $derived<ImageEditorTemplate[]>([
		...(workspaceTemplates.data ?? []).filter((template) => !template.built_in),
		...(starterTemplates.data ?? [])
	]);
	const examples = $derived(TEMPLATE_IDS.map((id) => newDocument(id)));
	// One cache per workspace, bounded by the fixed set of example tiles.
	const thumbnails = $derived.by(() => {
		void workspaceId;
		return new SvelteMap<string, ScreenshotPreviewImage | null>();
	});
	function observeExample(example: ScreenshotDocument): Attachment {
		return (node) => {
			const workspace = workspaceId;
			const cache = thumbnails;
			const id = example.template_id;
			if (!workspace || untrack(() => cache.get(id))) return;
			const controller = new AbortController();
			const observer = new IntersectionObserver((entries) => {
				if (controller.signal.aborted || !entries.some((entry) => entry.isIntersecting)) return;
				observer.disconnect();
				previewScreenshot(workspace, example, 1, controller.signal).then(
					(image) => {
						if (!controller.signal.aborted) cache.set(id, image);
					},
					() => {
						if (!controller.signal.aborted) cache.set(id, null);
					}
				);
			});
			observer.observe(node);
			return () => {
				observer.disconnect();
				controller.abort();
			};
		};
	}
	const canEdit = $derived(designs.data?.can_edit ?? false);
	/** One row of recent work leads to the rest, so the templates stay in reach. */
	const RECENT_DESIGNS = 4;
	const savedDesigns = $derived(designs.data?.designs ?? []);
	const shownDesigns = $derived(
		showAllDesigns ? savedDesigns : savedDesigns.slice(0, RECENT_DESIGNS)
	);
	const tile =
		'relative block overflow-hidden rounded-xl bg-muted after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-foreground/8 motion-safe:after:transition-shadow after:ring-inset group-enabled:group-hover:after:ring-foreground/25';

	function selectKind(next: string): void {
		if (!KINDS.some((candidate) => candidate === next)) return;
		const url = new URL(page.url.href);
		url.searchParams.set('type', next);
		// replaceState is shallow and leaves page.url, which `kind` reads, unchanged.
		void goto(resolveAppPath(`${url.pathname}${url.search}`), {
			replace: true,
			reset: false
		});
	}

	function editorPath(id: string) {
		return resolveAppPath(
			`/templates/${id}${returnToken ? `?return_token=${encodeURIComponent(returnToken)}` : ''}`
		);
	}

	async function create(document: ScreenshotDocument, key: string) {
		if (busy || !canEdit) return;
		busy = key;
		error = '';
		const expectedWorkspace = workspaceId;
		try {
			const design = await createScreenshotDesign(expectedWorkspace, document);
			if (!disposed && workspaceId === expectedWorkspace) await goto(editorPath(design.id));
		} catch (cause) {
			if (!disposed && workspaceId === expectedWorkspace)
				error = toUserMessage(cause, m.templates_save_failed());
		} finally {
			busy = '';
		}
	}

	async function startDesign(template: ImageEditorTemplate) {
		if (busy || !workspaceId) return;
		busy = template.id;
		error = '';
		const expectedWorkspace = workspaceId;
		try {
			const name = imageEditorTemplateName(template);
			const design = await createDesignOrLocal(
				expectedWorkspace,
				() => instantiateImageEditorTemplate(template.id, expectedWorkspace, name),
				async () => {
					const { createGuestImageEditorDesignFromTemplate } =
						await import('#lib/image-editor/local-persistence.ts');
					return createGuestImageEditorDesignFromTemplate(template, name);
				}
			);
			if (!disposed && workspaceId === expectedWorkspace) {
				await goto(resolveAppPath(`/image-editor/${design.id}`));
				refreshAfterDenial(design.denied);
			}
		} catch (cause) {
			if (!disposed && workspaceId === expectedWorkspace)
				error = toUserMessage(cause, m.image_editor_template_use_failed());
		} finally {
			busy = '';
		}
	}
</script>

<svelte:head>
	<title>{m.common_templates()} · {appBranding.profile.display_name}</title>
</svelte:head>
<!-- Choosing a template opens it. The mark says so on hover and focus, and shows the wait. -->
{#snippet useMark(waiting: boolean)}
	<span
		class={[
			'absolute end-2.5 bottom-2.5 z-10 flex h-8 items-center gap-1.5 rounded-md bg-background px-2.5 text-sm font-medium text-foreground shadow-md transition-opacity duration-150 motion-reduce:transition-none',
			waiting
				? ''
				: 'opacity-0 group-enabled:group-hover:opacity-100 group-enabled:group-focus-visible:opacity-100'
		]}
		aria-hidden="true"
	>
		{#if waiting}
			<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
		{/if}
		{m.workflows_use_template()}
	</span>
{/snippet}

<PageContainer
	title={m.common_templates()}
	width="wide"
	loading={designs.isPending}
	loadingLayout="gallery"
>
	{#snippet navigation()}
		<Tabs value={kind} onValueChange={selectKind}>
			<TabsList
				class="no-scrollbar w-full justify-start overflow-x-auto overflow-y-hidden sm:w-auto"
				aria-label={m.templates_choose()}
			>
				<TabsTrigger value="designs">{m.media_designs()}</TabsTrigger>
				<TabsTrigger value="screenshots">{m.templates_screenshots()}</TabsTrigger>
				<TabsTrigger value="memes">{m.common_meme()}</TabsTrigger>
			</TabsList>
		</Tabs>
	{/snippet}
	{#if error}<InlineNotice tone="error" message={error} />{/if}
	{#if designs.isError && !designs.data}
		<InlineNotice tone="error" message={toUserMessage(designs.error, m.templates_load_failed())}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => designs.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else}
		{#if !canEdit}<InlineNotice message={m.templates_read_only()} />{/if}
		{#if mediaID}
			<section class="mb-6 space-y-3 rounded-md border p-4">
				<SectionHeading level={2} size="section">{m.templates_use_recipe()}</SectionHeading>
				{#if recipe.isError && !recipe.data}
					<InlineNotice tone="error" message={m.templates_load_failed()}>
						{#snippet actions()}
							<Button variant="outline" size="sm" onclick={() => recipe.refetch()}>
								{m.common_retry()}
							</Button>
						{/snippet}
					</InlineNotice>
				{:else}
					<Button
						disabled={Boolean(busy) || !canEdit || !recipe.data}
						onclick={() => {
							if (recipe.data) void create(recipe.data.document, 'recipe');
						}}
					>
						{m.templates_use_recipe()}
					</Button>
				{/if}
			</section>
		{/if}

		{#if kind !== 'designs' && savedDesigns.length > 0}
			<section class="mb-8 space-y-3" aria-label={m.common_your_designs()}>
				<div class="flex min-h-9 items-center justify-between gap-3">
					<SectionHeading>{m.common_your_designs()}</SectionHeading>
					{#if savedDesigns.length > RECENT_DESIGNS}
						<Button
							variant="ghost"
							size="sm"
							aria-expanded={showAllDesigns}
							onclick={() => {
								showAllDesigns = !showAllDesigns;
								if (!showAllDesigns) offset = 0;
							}}
						>
							{showAllDesigns
								? m.links_show_less()
								: m.templates_show_all({
										count: designs.data?.total ?? savedDesigns.length
									})}
						</Button>
					{/if}
				</div>
				<ul class="grid grid-cols-2 gap-x-3 gap-y-5 @3xl:grid-cols-4 @3xl:gap-x-5">
					{#each shownDesigns as design (design.id)}
						<li class="group relative min-w-0">
							<a
								href={editorPath(design.id)}
								class="block rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
							>
								<span class={[tile, 'aspect-[3/2]']} aria-hidden="true">
									{#key design.revision}<DesignPicture {workspaceId} {design} />{/key}
								</span>
								<span class="mt-2 block pe-9">
									<span class="block truncate text-sm font-medium" dir="auto">{design.title}</span>
									<span class="mt-0.5 block truncate text-xs text-muted-foreground">
										{templateName(design.template_id)} · {formatRelativeTime(design.updated_at)}
									</span>
								</span>
							</a>
							{#if canEdit}
								<Button
									variant="ghost"
									size="icon-sm"
									class="absolute end-0 bottom-0.5 transition-opacity focus-visible:opacity-100 motion-reduce:transition-none [@media(pointer:fine)]:opacity-0 [@media(pointer:fine)]:group-focus-within:opacity-100 [@media(pointer:fine)]:group-hover:opacity-100"
									aria-label={m.templates_delete_named({ name: design.title })}
									onclick={() => {
										deleteID = design.id;
										deleteOpen = true;
									}}
								>
									<ThemeIcon role="delete" class="size-4" />
								</Button>
							{/if}
						</li>
					{/each}
				</ul>
				{#if showAllDesigns && (designs.data?.total ?? 0) > 40}
					<div class="flex justify-end gap-2">
						<Button
							variant="outline"
							size="sm"
							disabled={offset === 0}
							onclick={() => (offset = Math.max(0, offset - 40))}
						>
							{m.common_previous()}
						</Button><Button
							variant="outline"
							size="sm"
							disabled={offset + 40 >= (designs.data?.total ?? 0)}
							onclick={() => (offset += 40)}
						>
							{m.common_next()}
						</Button>
					</div>
				{/if}
			</section>
		{/if}

		{#if kind === 'designs'}
			<section aria-label={m.media_designs()}>
				{#if starterTemplates.isError && !starterTemplates.data}
					<InlineNotice tone="error" message={m.image_editor_templates_load_failed()}>
						{#snippet actions()}
							<Button size="sm" variant="outline" onclick={() => void starterTemplates.refetch()}>
								{m.common_retry()}
							</Button>
						{/snippet}
					</InlineNotice>
				{/if}
				<div
					class="grid grid-cols-2 gap-x-3 gap-y-5 @3xl:grid-cols-3 @3xl:gap-x-5 @5xl:grid-cols-4"
				>
					{#if starterTemplates.isPending}
						{#each { length: 8 }, index (index)}
							<Skeleton class="mb-9 aspect-square rounded-xl" />
						{/each}
					{/if}
					{#each designTemplates as template (template.id)}
						<button
							type="button"
							class="group min-w-0 rounded-xl text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none disabled:opacity-60"
							onclick={() => void startDesign(template)}
							disabled={Boolean(busy) || !canEdit}
						>
							<span class={[tile, 'aspect-square']} aria-hidden="true">
								<TemplatePreview
									document={template.document}
									label={imageEditorTemplateName(template)}
									cached
								/>
								{@render useMark(busy === template.id)}
							</span>
							<span class="mt-2 block text-sm font-medium wrap-anywhere" dir="auto">
								{imageEditorTemplateName(template)}
							</span>
						</button>
					{/each}
				</div>
			</section>
		{:else if kind === 'screenshots'}
			<section aria-label={m.templates_choose()}>
				{#if savedDesigns.length > 0}
					<div class="mb-3"><SectionHeading>{m.templates_choose()}</SectionHeading></div>
				{/if}
				<div class="grid grid-cols-2 gap-x-3 gap-y-5 @3xl:grid-cols-4 @3xl:gap-x-5">
					{#each examples as document (document.template_id)}
						{@const thumbnail = thumbnails.get(document.template_id)}
						<button
							type="button"
							class="group min-w-0 rounded-xl text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none disabled:opacity-60"
							disabled={!canEdit || Boolean(busy)}
							onclick={() => create(document, document.template_id)}
						>
							<span class={[tile, 'aspect-square']} aria-hidden="true">
								<span
									class="absolute inset-3 flex items-center justify-center @sm:inset-5"
									{@attach observeExample(document)}
								>
									{#if thumbnail}
										<img
											src={thumbnail.url}
											width={thumbnail.width}
											height={thumbnail.height}
											alt=""
											class="max-h-full w-auto rounded-sm shadow-sm"
										/>
									{:else if thumbnail === null}
										<ThemeIcon role="image" class="size-6 text-muted-foreground" />
									{:else}
										<Skeleton class="size-full rounded-sm" />
									{/if}
								</span>
								{@render useMark(busy === document.template_id)}
							</span>
							<span class="mt-2 block text-sm font-medium wrap-anywhere">
								{templateName(document.template_id)}
							</span>
						</button>
					{/each}
				</div>
			</section>
		{:else}
			<section aria-label={m.common_meme()}>
				<fieldset disabled={!canEdit || Boolean(busy)} class="min-w-0">
					{#key workspaceId}
						<MemeBrowser
							{workspaceId}
							language={getLocaleTag()}
							onSelect={(template, captions, altText) =>
								create(memeDocument(template, captions, altText), 'meme')}
						/>
					{/key}
				</fieldset>
			</section>
		{/if}
	{/if}
</PageContainer>
<DestructiveConfirmDialog
	bind:open={deleteOpen}
	title={m.templates_delete_title()}
	description={m.templates_delete_description()}
	onConfirm={async () => {
		await deleteScreenshotDesign(workspaceId, deleteID);
		return { ok: true };
	}}
/>
