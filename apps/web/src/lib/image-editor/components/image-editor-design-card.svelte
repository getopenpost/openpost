<!-- One card for a saved design, whether it lives in the workspace or only in this browser. -->
<script lang="ts">
	import TruncatedName from './truncated-name.svelte';
	import IconTooltip from './icon-tooltip.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import ProjectStorageStatus from '#lib/components/project-storage-status.svelte';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { formatRelativeTime } from '#lib/format-relative-time.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import TemplatePreview from './template-preview.svelte';
	import type { ImageEditorDocument } from '../types';

	let {
		href,
		title,
		storage,
		pageCount,
		width,
		height,
		updatedAt,
		previewMediaID,
		document,
		deleteLabel,
		ondelete
	}: {
		href: string;
		title: string;
		storage: 'cloud' | 'local';
		pageCount: number;
		width: number;
		height: number;
		updatedAt: string;
		previewMediaID?: string;
		document?: ImageEditorDocument;
		deleteLabel?: string;
		ondelete?: () => void;
	} = $props();

	const edited = $derived.by(() => {
		const time = formatRelativeTime(updatedAt);
		return time ? m.image_editor_design_edited({ time }) : '';
	});
	const pages = $derived(
		pageCount === 1
			? m.editors_page_count_one({ count: pageCount })
			: m.editors_page_count_many({ count: pageCount })
	);
</script>

<div class="group relative min-w-0 overflow-hidden rounded-xl border bg-card">
	<a {href} class="block focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
		<div class="flex aspect-[4/3] items-center justify-center overflow-hidden bg-muted">
			{#if previewMediaID}
				<img
					src={getAuthenticatedMediaURL(`/media/${previewMediaID}`)}
					alt=""
					class="size-full object-contain p-2"
					loading="lazy"
				/>
			{:else if document}
				<TemplatePreview {document} label={title} compact cached />
			{:else}
				<!-- Without a preview, show the design's shape so formats stay recognisable. -->
				<span class="flex size-20 items-center justify-center" aria-hidden="true">
					<span
						class="max-h-full max-w-full rounded-xs border border-foreground/30 bg-background"
						style:aspect-ratio={`${width}/${height}`}
						style:height={height > width ? '100%' : 'auto'}
						style:width={width >= height ? '100%' : 'auto'}
					></span>
				</span>
			{/if}
		</div>
		<div class="space-y-1 border-t px-3 py-2.5">
			<p class="flex text-sm font-medium"><TruncatedName text={title} /></p>
			<div
				class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
			>
				<ProjectStorageStatus {storage} />
				<span>{pages}</span>
				<bdi dir="ltr">{width} × {height}</bdi>
				{#if edited}<span>{edited}</span>{/if}
			</div>
		</div>
	</a>
	{#if ondelete}
		<IconTooltip label={deleteLabel ?? ''}>
			{#snippet trigger(props)}
				<Button
					{...props}
					variant="ghost"
					size="icon-sm"
					class="absolute end-2 top-2 bg-background/90 [@media(pointer:coarse)]:size-11"
					onclick={ondelete}
					aria-label={deleteLabel}
				>
					<ThemeIcon role="delete" />
				</Button>
			{/snippet}
		</IconTooltip>
	{/if}
</div>
