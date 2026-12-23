<!--
	The format grid, custom size and template browser shared by every Image Editor
	start page, so the main entry and the composer handoff offer the same choices.
-->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import * as Popover from '@openpost/ui/components/popover';
	import type { Snippet } from 'svelte';
	import EditorFormatButton from '#lib/components/editor-format-button.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import ImageEditorTemplateCard from './image-editor-template-card.svelte';
	import { imageEditorPresetName } from '../preset-name';
	import { imageEditorTemplateName as templateName } from '../template-name';
	import type { ImageEditorPreset, ImageEditorTemplate } from '../types';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		presets,
		templates,
		workspaceTemplates = [],
		workspaceTemplatesPending = false,
		workspaceTemplatesFailed = false,
		creating,
		formatsSection = $bindable(null),
		onPreset,
		onCustom,
		onTemplate,
		onRetryWorkspaceTemplates,
		recent
	}: {
		presets: ImageEditorPreset[];
		/** Built-in starter templates. */
		templates: ImageEditorTemplate[];
		workspaceTemplates?: ImageEditorTemplate[];
		workspaceTemplatesPending?: boolean;
		workspaceTemplatesFailed?: boolean;
		/** The preset key or template ID being created, or empty. */
		creating: string;
		formatsSection?: HTMLElement | null;
		onPreset: (preset: ImageEditorPreset) => void;
		onCustom: (width: number, height: number) => void;
		onTemplate: (template: ImageEditorTemplate) => void;
		onRetryWorkspaceTemplates?: () => void;
		/** Saved designs, shown between the formats and the templates. */
		recent?: Snippet;
	} = $props();

	const featuredTemplateIDs = [
		'builtin-quick-announcement',
		'builtin-how-to-carousel',
		'builtin-quote-card',
		'builtin-linkedin-insight',
		'builtin-photo-caption',
		'builtin-bold-announcement',
		'builtin-story-prompt',
		'builtin-youtube-focus'
	];

	let customOpen = $state(false);
	let customWidth = $state(1080);
	let customHeight = $state(1080);
	let templateSearch = $state('');
	let showAllTemplates = $state(false);
	let query = $derived(templateSearch.trim().toLocaleLowerCase());
	let featuredTemplates = $derived.by(() => {
		const featured = featuredTemplateIDs.flatMap(
			(id) => templates.find((template) => template.id === id) ?? []
		);
		return featured.length >= 4 ? featured.slice(0, 8) : templates.slice(0, 8);
	});
	let matchingWorkspaceTemplates = $derived(
		workspaceTemplates.filter((template) => matches(template, query))
	);
	let matchingStarterTemplates = $derived(templates.filter((template) => matches(template, query)));
	let visibleStarterTemplates = $derived(
		query || showAllTemplates ? matchingStarterTemplates : featuredTemplates
	);

	function matches(template: ImageEditorTemplate, search: string): boolean {
		if (!search) return true;
		return `${templateName(template)} ${template.category}`.toLocaleLowerCase().includes(search);
	}
</script>

<section aria-labelledby="formats-heading" bind:this={formatsSection}>
	<SectionHeading level={2} size="section" id="formats-heading" class="mb-3">
		{m.common_choose_a_format()}
	</SectionHeading>
	<!-- One swipeable row on phones, so saved designs stay close to the top. -->
	<div
		class="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 py-1 *:w-60 *:shrink-0 *:snap-start sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 sm:py-0 sm:*:w-auto lg:grid-cols-4"
	>
		{#each presets as preset (preset.key)}
			<EditorFormatButton
				label={imageEditorPresetName(preset)}
				width={preset.width_px}
				height={preset.height_px}
				disabled={Boolean(creating)}
				busy={creating === preset.key}
				onclick={() => onPreset(preset)}
			/>
		{/each}
		<Popover.Root bind:open={customOpen}>
			<Popover.Trigger disabled={Boolean(creating)}>
				{#snippet child({ props })}
					<EditorFormatButton
						{...props}
						label={m.common_custom_size()}
						width={1}
						height={1}
						detail={m.image_editor_custom_size_range()}
						custom
						busy={creating === 'custom'}
						disabled={Boolean(creating)}
					/>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content class="w-72 p-3" align="end">
				<form
					class="grid grid-cols-2 gap-3"
					onsubmit={(event) => {
						event.preventDefault();
						customOpen = false;
						onCustom(customWidth, customHeight);
					}}
				>
					<label class="grid gap-1.5 text-sm">
						<span class="font-medium">{m.image_editor_width()}</span>
						<Input
							type="number"
							min="64"
							max="4096"
							required
							class="tabular-nums"
							bind:value={customWidth}
						/>
					</label>
					<label class="grid gap-1.5 text-sm">
						<span class="font-medium">{m.common_height()}</span>
						<Input
							type="number"
							min="64"
							max="4096"
							required
							class="tabular-nums"
							bind:value={customHeight}
						/>
					</label>
					<Button type="submit" class="col-span-2">{m.image_editor_create_custom()}</Button>
				</form>
			</Popover.Content>
		</Popover.Root>
	</div>
</section>

{@render recent?.()}

<section class="mt-12 space-y-8" aria-labelledby="templates-heading">
	<div class="flex flex-wrap items-end justify-between gap-3">
		<SectionHeading level={2} size="section" id="templates-heading">
			{m.common_templates()}
		</SectionHeading>
		<div class="relative w-full max-w-xs">
			<ThemeIcon
				role="search"
				class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
			/>
			<Input
				type="search"
				bind:value={templateSearch}
				class="ps-9"
				placeholder={m.common_search_templates()}
				aria-label={m.common_search_templates()}
			/>
		</div>
	</div>

	{#if workspaceTemplatesFailed || (workspaceTemplatesPending && workspaceTemplates.length === 0) || matchingWorkspaceTemplates.length > 0}
		<section aria-labelledby="workspace-templates-heading">
			<h3 id="workspace-templates-heading" class="mb-3 text-xs font-medium text-muted-foreground">
				{m.image_editor_workspace_templates()}
			</h3>
			{#if workspaceTemplatesFailed}
				<InlineNotice tone="error" message={m.image_editor_templates_load_failed()}>
					{#snippet actions()}{#if onRetryWorkspaceTemplates}<Button
								size="sm"
								variant="outline"
								onclick={onRetryWorkspaceTemplates}>{m.common_retry()}</Button
							>{/if}{/snippet}
				</InlineNotice>
			{:else if workspaceTemplatesPending && workspaceTemplates.length === 0}
				<p role="status" class="text-sm text-muted-foreground">{m.media_loading_templates()}</p>
			{/if}
			{#if matchingWorkspaceTemplates.length > 0}
				<div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
					{#each matchingWorkspaceTemplates as template (template.id)}
						{@render templateCard(template)}
					{/each}
				</div>
			{/if}
		</section>
	{/if}

	{#if visibleStarterTemplates.length > 0}
		<section aria-labelledby="starter-templates-heading">
			<h3 id="starter-templates-heading" class="mb-3 text-xs font-medium text-muted-foreground">
				{m.image_editor_starter_templates()}
			</h3>
			<div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
				{#each visibleStarterTemplates as template (template.id)}
					{@render templateCard(template)}
				{/each}
			</div>
			{#if !query && templates.length > featuredTemplates.length}
				<Button
					class="mt-4"
					variant="outline"
					onclick={() => (showAllTemplates = !showAllTemplates)}
				>
					{showAllTemplates
						? m.image_editor_show_fewer_templates()
						: m.image_editor_show_all_templates({ count: templates.length })}
				</Button>
			{/if}
		</section>
	{/if}

	{#if query && matchingWorkspaceTemplates.length === 0 && visibleStarterTemplates.length === 0}
		<p class="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">
			{m.image_editor_no_templates_found()}
		</p>
	{/if}
</section>

{#snippet templateCard(template: ImageEditorTemplate)}
	<ImageEditorTemplateCard {template} {creating} onselect={() => onTemplate(template)} />
{/snippet}
