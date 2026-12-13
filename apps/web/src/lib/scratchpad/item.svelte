<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { mediaMetadataQueryOptions, type ScratchpadItem } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import { mediaQueryAPI } from '#lib/query/media.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { parseDate } from '@internationalized/date';
	import { isInspiration } from './plan.ts';

	let {
		item,
		plan,
		open,
		draft,
		compact = false,
		selected = false
	}: {
		item: ScratchpadItem;
		plan: () => void;
		open: (action: 'note' | 'adapt' | 'draft') => void;
		draft?: string;
		compact?: boolean;
		selected?: boolean;
	} = $props();
	const reference = $derived(isInspiration(item));
	const source = $derived(
		item.source_url && URL.canParse(item.source_url)
			? new URL(item.source_url).hostname
			: item.source_url
	);
	const metadata = createQuery(() =>
		mediaMetadataQueryOptions(mediaQueryAPI, item.workspace_id, item.media_ids ?? [])
	);
	const linked = $derived(item.publication_id);
	const text = $derived(
		(linked ? draft : item.draft_text) ||
			item.text ||
			item.source_excerpt ||
			item.source_author ||
			source ||
			m.scratchpad_untitled()
	);
	const day = $derived(
		item.planned_date
			? parseDate(item.planned_date).toDate('UTC').toLocaleDateString(getLocaleTag(), {
					day: 'numeric',
					month: 'short',
					timeZone: 'UTC'
				})
			: ''
	);
	const action = $derived(
		linked
			? m.common_open_post()
			: reference
				? m.scratchpad_adapt()
				: item.draft_text
					? m.common_edit()
					: m.scratchpad_start()
	);
	const href = $derived(
		linked ? resolveAppPath('/publications/' + encodeURIComponent(linked)) : undefined
	);
</script>

<article
	tabindex="-1"
	id={'scratch-' + item.id}
	draggable="true"
	ondragstart={(event) => event.dataTransfer?.setData('application/x-openpost-note', item.id)}
	class={[
		'group/item relative flex min-w-0 scroll-mb-28 flex-col gap-2 rounded-xl border p-3 text-start text-card-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
		selected
			? 'border-primary/50 bg-accent/60'
			: compact
				? 'border-transparent hover:bg-muted/70'
				: 'border-border/80 bg-card hover:border-foreground/25'
	]}
>
	{#each (metadata.data?.media ?? []).slice(0, compact ? 1 : 4) as asset (asset.id)}
		<MediaThumbnail
			item={{ ...asset, url: asset.url ?? '', mime_type: asset.mime_type ?? '' }}
			class={compact
				? 'h-16 w-full rounded-md object-cover'
				: 'aspect-video max-h-56 w-full rounded-md object-cover'}
		/>
	{/each}
	<div class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
		<ThemeIcon
			role={reference ? 'link' : linked || item.draft_text ? 'edit' : 'file'}
			class="size-3.5 shrink-0"
		/>
		{#if reference && source}
			<a
				class="relative z-10 truncate underline-offset-2 hover:underline"
				href={item.source_url}
				target="_blank"
				rel="noreferrer noopener">{source}</a
			>
		{:else}
			<span class="truncate"
				>{reference
					? m.scratchpad_inspire()
					: draft || item.draft_text
						? m.activity_status_draft()
						: linked
							? m.common_post()
							: m.feedback_category_idea()}</span
			>
		{/if}
		{#if item.source_author}<span class="min-w-0 truncate" dir="auto">{item.source_author}</span
			>{/if}
		<div class="relative z-10 ms-auto flex shrink-0 items-center">
			{#if !reference && (!linked || draft)}<Button
					size="sm"
					class="h-7 gap-1 px-1.5 text-xs"
					variant="ghost"
					aria-label={day || m.common_plan()}
					title={m.common_plan()}
					onclick={plan}
				>
					<ThemeIcon role="calendar" class="size-3.5" />{day || m.common_plan()}
				</Button>{/if}
			<Button
				variant="ghost"
				size="icon-sm"
				class="size-7"
				aria-label={m.scratchpad_edit()}
				title={m.scratchpad_edit()}
				onclick={() => open('note')}><ThemeIcon role="edit" class="size-3.5" /></Button
			>
		</div>
	</div>
	{#if reference && !item.text && !item.source_excerpt && source}
		<p class="truncate text-sm" dir="auto">{item.source_url}</p>
	{:else}
		<p
			class={[
				'wrap-anywhere whitespace-pre-wrap',
				compact ? 'line-clamp-3 text-sm' : 'line-clamp-6 text-[0.9375rem]'
			]}
			dir="auto"
		>
			{text}
		</p>
	{/if}
	{#if reference && item.source_excerpt && item.text}<p
			class="line-clamp-2 border-s-2 ps-2 text-sm wrap-anywhere text-muted-foreground"
			dir="auto"
		>
			{item.source_excerpt}
		</p>{/if}
	<div class="mt-auto flex min-w-0 items-center justify-between gap-2">
		{#if item.reference_ids?.length}
			<span class="flex min-w-0 items-center gap-1 truncate text-xs text-muted-foreground"
				><ThemeIcon role="link" class="size-3.5" />{item.reference_ids.length}</span
			>
		{/if}
		<Button
			{href}
			variant="ghost"
			size="sm"
			class="static ms-auto h-7 px-1.5 text-xs font-medium text-muted-foreground after:absolute after:inset-0 after:rounded-xl hover:text-foreground"
			onclick={() => {
				if (!linked) open(reference ? 'adapt' : 'draft');
			}}
		>
			{action}<ThemeIcon role="arrow-right" class="size-3.5" />
		</Button>
	</div>
</article>
