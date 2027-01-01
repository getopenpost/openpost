<script lang="ts">
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { createQuery } from '@tanstack/svelte-query';
	import { imageEditorPublicTemplatesQueryOptions } from '@openpost/query-catalog';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import SectionHeader from '#lib/components/section-header.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { cloudCreationBlock, refreshAfterDenial } from '#lib/cloud-creation.ts';
	import { instantiateImageEditorTemplate } from '#lib/image-editor/api.ts';
	import { createDesignOrLocal } from '#lib/image-editor/create-design.ts';
	import { imageEditorTemplateName } from '#lib/image-editor/template-name.ts';
	import type { ImageEditorTemplate } from '#lib/image-editor/types.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import FileDrop from '#lib/studio/file-drop.svelte';
	import Library from '#lib/studio/library.svelte';
	import RecentWork from '#lib/studio/recent-work.svelte';
	import ToolPicture from '#lib/studio/tool-picture.svelte';
	import { showToast } from '#lib/toast.ts';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';

	let disposed = false;
	onDestroy(() => {
		disposed = true;
	});

	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const canEdit = $derived(
		Boolean(workspaceID) && !cloudCreationBlock(workspaceCtx.currentWorkspace)
	);
	let files = $state<FileDrop>();

	const starters = createQuery(() =>
		imageEditorPublicTemplatesQueryOptions<WebImageEditorQueryData>(imageEditorQueryAPI)
	);
	const templates = $derived<ImageEditorTemplate[]>(starters.data ?? []);

	let previewAttempt = $state(0);
	const preview = new OnDemand(
		() => import('#lib/image-editor/components/template-preview.svelte'),
		() => {
			void previewAttempt;
			return templates.length > 0;
		}
	);

	let starting = $state('');
	async function startTemplate(template: ImageEditorTemplate): Promise<void> {
		if (starting || !workspaceID) return;
		const workspace = workspaceID;
		starting = template.id;
		try {
			const name = imageEditorTemplateName(template);
			const design = await createDesignOrLocal(
				workspace,
				() => instantiateImageEditorTemplate(template.id, workspace, name),
				async () => {
					const { createGuestImageEditorDesignFromTemplate } =
						await import('#lib/image-editor/local-persistence.ts');
					return createGuestImageEditorDesignFromTemplate(template, name);
				}
			);
			if (!disposed && workspace === workspaceID) {
				await goto(resolveAppPath(`/image-editor/${design.id}`));
				refreshAfterDenial(design.denied);
			}
		} catch (cause) {
			if (!disposed && workspace === workspaceID)
				showToast(toUserMessage(cause, m.image_editor_template_use_failed()), 'error');
		} finally {
			starting = '';
		}
	}

	const tools = $derived([
		{ tool: 'image', href: '/image-editor', title: m.editor_start_image_title() },
		{ tool: 'video', href: '/video-editor', title: m.editor_start_video_title() },
		{
			tool: 'trim',
			href: '/video-editor/new?preset=quick-trim',
			title: m.video_editor_quick_trim_title()
		},
		{ tool: 'record', href: '/record', title: m.record_title() }
	] as const);
</script>

<svelte:head>
	<title>{appBranding.title(m.nav_studio())}</title>
</svelte:head>

{#snippet templatePicture(template: ImageEditorTemplate)}
	{#if preview.component}
		<preview.component
			document={template.document}
			label={imageEditorTemplateName(template)}
			compact
			cached
		/>
	{:else if preview.failed}
		<span class="grid size-full place-items-center bg-muted text-muted-foreground">
			<ThemeIcon role="image" class="size-6" />
		</span>
	{:else}
		<Skeleton class="size-full" />
	{/if}
{/snippet}

{#snippet startFromTemplate()}
	{#if canEdit && templates.length > 0}
		<section class="space-y-3" aria-label={m.common_start_from_a_template()}>
			<SectionHeader title={m.common_start_from_a_template()} />
			<ul class="studio-row">
				{#each templates.slice(0, 6) as template (template.id)}
					<li class="min-w-0">
						<button
							type="button"
							class="group block w-full rounded-lg text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
							aria-busy={starting === template.id}
							aria-disabled={Boolean(starting)}
							onclick={() => void startTemplate(template)}
						>
							<span
								class="relative block aspect-4/3 overflow-hidden rounded-lg after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-foreground/8 after:ring-inset group-hover:after:ring-foreground/25 motion-safe:after:transition-shadow"
								aria-hidden="true"
							>
								{@render templatePicture(template)}
								{#if starting === template.id}
									<span class="absolute inset-0 z-10 grid place-items-center bg-background/70">
										<ProtectedIcon
											icon="loading"
											class="size-5 animate-spin motion-reduce:animate-none"
										/>
									</span>
								{/if}
							</span>
							<span class="mt-2 block truncate text-sm font-medium" dir="auto">
								{imageEditorTemplateName(template)}
							</span>
						</button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
{/snippet}

<PageContainer title={m.nav_studio()} width="wide" headerActionLayout="inline">
	{#snippet actions()}
		{#if canEdit}
			<Button variant="outline" onclick={() => files?.choose()}>
				<ThemeIcon role="upload" class="size-4" />
				{m.studio_open_file()}
			</Button>
		{/if}
	{/snippet}

	<!-- The starting row shows the first templates, so the library entry shows others. -->
	<div class="space-y-8 @3xl:space-y-10">
		<ul class="grid grid-cols-2 gap-3 @3xl:grid-cols-4 @3xl:gap-5" aria-label={m.common_create()}>
			{#each tools as tool (tool.tool)}
				<li class="min-w-0">
					<a
						href={resolveAppPath(tool.href)}
						class="group block rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
					>
						<span class="block overflow-hidden rounded-xl ring-1 ring-foreground/8">
							<ToolPicture tool={tool.tool} />
						</span>
						<span class="mt-2.5 block text-base leading-6 font-semibold wrap-anywhere">
							{tool.title}
						</span>
					</a>
				</li>
			{/each}
		</ul>

		{#if preview.failed && !preview.component && templates.length > 0}
			<InlineNotice tone="error" message={m.preview_load_failed()}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => previewAttempt++}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if workspaceID}
			{#key workspaceID}
				<RecentWork workspaceId={workspaceID} empty={startFromTemplate} />
			{/key}
			<section class="space-y-3" aria-label={m.studio_group_library()}>
				<SectionHeader title={m.studio_group_library()} />
				<Library
					workspaceId={workspaceID}
					templates={templates.slice(6)}
					thumbnail={templatePicture}
				/>
			</section>
		{/if}
	</div>
</PageContainer>

<FileDrop bind:this={files} workspaceId={workspaceID} enabled={canEdit && Boolean(workspaceID)} />

<style>
	/* One row whatever the width: it scrolls sideways on phones and fits six on a desktop. */
	:global(.studio-row) {
		display: grid;
		grid-auto-columns: max(9.5rem, calc((100% - 5rem) / 6));
		grid-auto-flow: column;
		gap: 1rem;
		margin-inline: -0.25rem;
		padding: 0.25rem;
		overflow-x: auto;
		scroll-padding-inline: 0.25rem;
		scroll-snap-type: x proximity;
		scrollbar-width: none;
	}
	:global(.studio-row > li) {
		scroll-snap-align: start;
	}
</style>
