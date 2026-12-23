<!--
	The one home for templates: Image Editor designs, screenshot cards and memes,
	as underline tabs, with your saved template drafts below.
-->
<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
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
	import { formatRelativeTime } from '#lib/format-relative-time.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { createScreenshotDesign, deleteScreenshotDesign } from '#lib/screenshot-templates/api.ts';
	import { screenshotTemplateAPI } from '#lib/query/screenshot-templates.ts';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { instantiateImageEditorTemplate } from '#lib/image-editor/api.ts';
	import { imageEditorTemplateName } from '#lib/image-editor/template-name.ts';
	import type { ImageEditorTemplate } from '#lib/image-editor/types.ts';
	import TemplatePreview from '#lib/image-editor/components/template-preview.svelte';
	import { newDocument, templateName, TEMPLATE_IDS } from '#lib/screenshot-templates/document.ts';
	import MemeBrowser from '#lib/meme-generator/browser.svelte';
	import { memeDocument } from '#lib/screenshot-templates/meme.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import ServerPreview from '#lib/screenshot-templates/server-preview.svelte';
	import { previewScreenshot, type ScreenshotPreviewImage } from '#lib/screenshot-templates/api.ts';

	type TemplateKind = 'designs' | 'screenshots' | 'memes';
	const KINDS: readonly TemplateKind[] = ['designs', 'screenshots', 'memes'];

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
	const thumbnails = new SvelteMap<string, ScreenshotPreviewImage>();
	$effect(() => {
		const workspace = workspaceId;
		if (!workspace) return;
		const controller = new AbortController();
		for (const example of examples) {
			const key = `${workspace}:${example.template_id}`;
			if (untrack(() => thumbnails.has(key))) continue;
			previewScreenshot(workspace, example, 1, controller.signal)
				.then((image) => thumbnails.set(key, image))
				.catch(() => {});
		}
		return () => controller.abort();
	});
	const canEdit = $derived(designs.data?.can_edit ?? false);
	const tile =
		'relative block aspect-square overflow-hidden rounded-xl bg-muted after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-foreground/8 after:transition-shadow after:ring-inset group-enabled:group-hover:after:ring-foreground/25';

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

	function editorURL(id: string) {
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
			if (workspaceId === expectedWorkspace) await goto(editorURL(design.id));
		} catch (cause) {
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
			const design = await instantiateImageEditorTemplate(
				template.id,
				expectedWorkspace,
				imageEditorTemplateName(template)
			);
			if (workspaceId === expectedWorkspace) {
				await goto(resolveAppPath(`/image-editor/${design.id}`));
			}
		} catch (cause) {
			error = toUserMessage(cause, m.image_editor_template_use_failed());
		} finally {
			busy = '';
		}
	}
</script>

<svelte:head><title>{m.common_templates()} · {appBranding.profile.display_name}</title></svelte:head
>
<!-- Choosing a template opens it. The mark says so on hover and focus, and shows the wait. -->
{#snippet useMark(waiting: boolean)}
	<span
		class={[
			'absolute end-2.5 bottom-2.5 z-10 flex h-8 items-center gap-1.5 rounded-md bg-background px-2.5 text-sm font-medium text-foreground shadow-md transition-opacity duration-150',
			waiting
				? ''
				: 'opacity-0 group-enabled:group-hover:opacity-100 group-enabled:group-focus-visible:opacity-100'
		]}
		aria-hidden="true"
	>
		{#if waiting}<ProtectedIcon
				icon="loading"
				class="size-4 animate-spin motion-reduce:animate-none"
			/>{/if}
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
	{#if designs.isError && !designs.data}<InlineNotice
			tone="error"
			message={toUserMessage(designs.error, m.templates_load_failed())}
			>{#snippet actions()}<Button variant="outline" size="sm" onclick={() => designs.refetch()}
					>{m.common_retry()}</Button
				>{/snippet}</InlineNotice
		>{:else}
		{#if !canEdit}<InlineNotice message={m.templates_read_only()} />{/if}
		{#if mediaID}<section class="mb-6 space-y-3 rounded-md border p-4">
				<SectionHeading level={2} size="section">{m.templates_use_recipe()}</SectionHeading>
				{#if recipe.isError && !recipe.data}<InlineNotice
						tone="error"
						message={m.templates_load_failed()}
						>{#snippet actions()}<Button
								variant="outline"
								size="sm"
								onclick={() => recipe.refetch()}>{m.common_retry()}</Button
							>{/snippet}</InlineNotice
					>{:else}<Button
						disabled={Boolean(busy) || !canEdit || !recipe.data}
						onclick={() => {
							if (recipe.data) void create(recipe.data.document, 'recipe');
						}}>{m.templates_use_recipe()}</Button
					>{/if}
			</section>{/if}

		{#if kind === 'designs'}
			<section aria-label={m.media_designs()}>
				{#if starterTemplates.isError && !starterTemplates.data}
					<InlineNotice tone="error" message={m.image_editor_templates_load_failed()}>
						{#snippet actions()}<Button
								size="sm"
								variant="outline"
								onclick={() => void starterTemplates.refetch()}>{m.common_retry()}</Button
							>{/snippet}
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
							<span class={tile} aria-hidden="true">
								<TemplatePreview
									document={template.document}
									label={imageEditorTemplateName(template)}
									cached
								/>
								{@render useMark(busy === template.id)}
							</span>
							<span class="mt-2 block text-sm font-medium wrap-anywhere" dir="auto"
								>{imageEditorTemplateName(template)}</span
							>
						</button>
					{/each}
				</div>
			</section>
		{:else if kind === 'screenshots'}
			<section aria-label={m.templates_choose()}>
				<div class="grid grid-cols-2 gap-x-3 gap-y-5 @3xl:grid-cols-4 @3xl:gap-x-5">
					{#each examples as document (document.template_id)}
						{@const thumbnail = thumbnails.get(`${workspaceId}:${document.template_id}`)}
						<button
							type="button"
							class="group min-w-0 rounded-xl text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none disabled:opacity-60"
							disabled={!canEdit || Boolean(busy)}
							onclick={() => create(document, document.template_id)}
						>
							<span class={tile} aria-hidden="true">
								<span class="absolute inset-3 flex items-center justify-center @sm:inset-5">
									{#if thumbnail}
										<img
											src={thumbnail.url}
											width={thumbnail.width}
											height={thumbnail.height}
											alt=""
											class="max-h-full w-auto rounded-sm shadow-sm"
										/>
									{:else}
										<Skeleton class="size-full rounded-sm" />
									{/if}
								</span>
								{@render useMark(busy === document.template_id)}
							</span>
							<span class="mt-2 block text-sm font-medium wrap-anywhere"
								>{templateName(document.template_id)}</span
							>
						</button>
					{/each}
				</div>
			</section>
		{:else}
			<section aria-label={m.common_meme()}>
				<fieldset disabled={!canEdit || Boolean(busy)} class="min-w-0">
					{#key workspaceId}<MemeBrowser
							{workspaceId}
							language={getLocaleTag()}
							onSelect={(template, captions, altText) =>
								create(memeDocument(template, captions, altText), 'meme')}
						/>{/key}
				</fieldset>
			</section>
		{/if}

		{#if kind !== 'designs' && (designs.data?.designs ?? []).length > 0}
			<section class="mt-10 space-y-3" aria-label={m.common_your_designs()}>
				<SectionHeading>{m.common_your_designs()}</SectionHeading>
				<ul class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
					{#each designs.data?.designs ?? [] as design (design.id)}
						{@const thumbnail = thumbnails.get(`${workspaceId}:${design.template_id}`)}
						<li class="group relative overflow-hidden rounded-xl border bg-card">
							<a
								href={editorURL(design.id)}
								class="block focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
							>
								<span
									class="relative block h-32 overflow-hidden border-b bg-muted/50"
									aria-hidden="true"
								>
									{#if thumbnail}<span
											class="absolute top-2 left-1/2 origin-top -translate-x-1/2 scale-[.24]"
											><ServerPreview image={thumbnail} /></span
										>{/if}
								</span>
								<span class="block p-3 pe-10">
									<span class="block truncate text-sm font-medium" dir="auto">{design.title}</span>
									<span class="mt-0.5 block truncate text-xs text-muted-foreground">
										{templateName(design.template_id)} · {formatRelativeTime(design.updated_at)}
									</span>
								</span>
							</a>
							{#if canEdit}<Button
									variant="ghost"
									size="icon-sm"
									class="absolute end-1.5 bottom-2.5"
									aria-label={m.templates_delete_named({ name: design.title })}
									onclick={() => {
										deleteID = design.id;
										deleteOpen = true;
									}}><ThemeIcon role="delete" class="size-4" /></Button
								>{/if}
						</li>
					{/each}
				</ul>
				{#if (designs.data?.total ?? 0) > 40}<div class="flex justify-end gap-2">
						<Button
							variant="outline"
							size="sm"
							disabled={offset === 0}
							onclick={() => (offset = Math.max(0, offset - 40))}>{m.common_previous()}</Button
						><Button
							variant="outline"
							size="sm"
							disabled={offset + 40 >= (designs.data?.total ?? 0)}
							onclick={() => (offset += 40)}>{m.common_next()}</Button
						>
					</div>{/if}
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
