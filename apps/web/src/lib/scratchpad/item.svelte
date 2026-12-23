<!-- One note on the wall: its words, its picture or link, its age, and the way to a post. -->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { mediaMetadataQueryOptions, type ScratchpadItem } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import { mediaQueryAPI } from '#lib/query/media.ts';
	import { linkPreviewQuery } from '#lib/query/link-previews.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { formatRelativeTime } from '#lib/format-relative-time.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { parseDate } from '@internationalized/date';
	import { isInspiration } from './plan.ts';

	let {
		item,
		plan,
		open,
		write,
		starting,
		inspire,
		remove,
		draft
	}: {
		item: ScratchpadItem;
		plan: () => void;
		open: (action: 'note' | 'adapt') => void;
		/** Opens the note as a new post. */
		write: () => void;
		starting: boolean;
		/** Keeps the note as someone else's words, for reference only. */
		inspire: () => void;
		remove: () => void;
		draft?: string;
	} = $props();
	const reference = $derived(isInspiration(item));
	const linked = $derived(item.publication_id);
	const host = $derived(
		item.source_url && URL.canParse(item.source_url)
			? new URL(item.source_url).hostname.replace(/^www\./, '')
			: item.source_url
	);
	const metadata = createQuery(() =>
		mediaMetadataQueryOptions(mediaQueryAPI, item.workspace_id, item.media_ids ?? [])
	);
	const pictures = $derived(metadata.data?.media ?? []);
	// A bare link says little. Ask for its title once, and only when nothing was saved with it.
	const preview = createQuery(() => {
		const options = linkPreviewQuery(item.source_url);
		return {
			...options,
			enabled: options.enabled && !item.source_excerpt && !item.source_author,
			retry: false
		};
	});
	const sourceTitle = $derived(item.source_author || preview.data?.title || '');
	const sourceText = $derived(item.source_excerpt || preview.data?.description || '');
	const words = $derived((linked ? draft : item.draft_text) || item.text);
	const day = $derived(
		item.planned_date
			? parseDate(item.planned_date).toDate('UTC').toLocaleDateString(getLocaleTag(), {
					day: 'numeric',
					month: 'short',
					timeZone: 'UTC'
				})
			: ''
	);
	const plannable = $derived(!reference && (!linked || Boolean(draft)));
	const name = $derived((words || sourceTitle || host || m.scratchpad_untitled()).slice(0, 40));
	const entries = $derived<ObjectMenuEntry[]>([
		{ kind: 'item', id: 'edit', label: m.scratchpad_edit(), icon: 'edit', run: () => open('note') },
		...(plannable
			? [
					{
						kind: 'item' as const,
						id: 'plan',
						label: m.common_plan(),
						icon: 'calendar' as const,
						run: plan
					}
				]
			: []),
		...(!linked && !item.draft_text && item.text && !item.source_url && !item.source_excerpt
			? [
					{
						kind: 'item' as const,
						id: 'inspire',
						label: m.scratchpad_save_inspiration(),
						icon: 'link' as const,
						run: inspire
					}
				]
			: []),
		{ kind: 'separator', id: 'end' },
		{
			kind: 'item',
			id: 'delete',
			label: m.scratchpad_delete(),
			icon: 'delete',
			destructive: true,
			run: remove
		}
	]);
</script>

<ContextMenu.Root>
	<ContextMenu.Trigger>
		{#snippet child({ props })}
			<article
				{...props}
				tabindex="-1"
				id={'scratch-' + item.id}
				class="group/item relative flex min-w-0 scroll-mb-28 flex-col overflow-hidden rounded-xl border bg-card text-start text-card-foreground transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
			>
				{#if pictures.length}
					<div class={['grid gap-px', pictures.length > 1 && 'grid-cols-2']}>
						{#each pictures.slice(0, 4) as asset (asset.id)}
							<MediaThumbnail
								item={{ ...asset, url: asset.url ?? '', mime_type: asset.mime_type ?? '' }}
								class="aspect-[4/3] w-full object-cover"
							/>
						{/each}
					</div>
				{:else if item.media_ids?.length && metadata.isPending}
					<div class="aspect-[4/3] w-full bg-muted"></div>
				{/if}
				<div class="grid min-w-0 gap-3 p-4 pb-2">
					{#if words}
						<p
							class="line-clamp-8 text-[0.9375rem]/relaxed wrap-anywhere whitespace-pre-wrap [unicode-bidi:plaintext]"
							dir="auto"
						>
							{words}
						</p>
					{/if}
					{#if item.source_url || item.source_excerpt || item.source_author}
						<div class="grid min-w-0 gap-1 rounded-lg bg-muted/60 px-3 py-2.5 text-sm">
							{#if sourceTitle}<p class="line-clamp-2 font-medium wrap-anywhere" dir="auto">
									{sourceTitle}
								</p>{/if}
							{#if sourceText}<p
									class="line-clamp-4 wrap-anywhere whitespace-pre-line text-muted-foreground [unicode-bidi:plaintext]"
									dir="auto"
								>
									{sourceText}
								</p>{/if}
							{#if host}<a
									class="relative z-1 flex max-w-full items-center gap-1.5 justify-self-start text-xs text-muted-foreground underline-offset-2 hover:underline"
									href={item.source_url}
									target="_blank"
									rel="noreferrer noopener"
									><ThemeIcon role="link" class="size-3.5 shrink-0" /><span class="truncate"
										>{host}</span
									></a
								>{/if}
						</div>
					{:else if !words && !pictures.length}
						<p class="text-sm text-muted-foreground">{m.scratchpad_untitled()}</p>
					{/if}
				</div>
				<div class="mt-auto flex min-w-0 items-center gap-1 p-2 ps-4 pt-0">
					<span class="min-w-0 truncate text-xs text-muted-foreground">
						{#if day}<button
								type="button"
								class="relative z-1 rounded-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
								aria-label={m.scratchpad_date({ date: day })}
								onclick={plan}>{day}</button
							>{:else if linked && draft}{m.activity_status_draft()}{:else}{formatRelativeTime(
								item.created_at
							)}{/if}
					</span>
					<ObjectActionsMenu
						class="relative z-1 ms-auto pointer-fine:opacity-0 pointer-fine:group-focus-within/item:opacity-100 pointer-fine:group-hover/item:opacity-100 pointer-fine:aria-expanded:opacity-100"
						label={m.common_actions_for({ name })}
						{entries}
					/>
					<Button
						href={linked
							? resolveAppPath('/publications/' + encodeURIComponent(linked))
							: undefined}
						variant="ghost"
						size="sm"
						class="static px-2 after:absolute after:inset-0 after:rounded-xl"
						disabled={starting}
						onclick={() => {
							if (linked) return;
							if (reference) open('adapt');
							else write();
						}}
					>
						{linked ? m.common_open_post() : m.scratchpad_start()}
					</Button>
				</div>
			</article>
		{/snippet}
	</ContextMenu.Trigger>
	<ContextMenu.Content class="min-w-52">
		<ObjectMenuEntries kind="context" {entries} />
	</ContextMenu.Content>
</ContextMenu.Root>
