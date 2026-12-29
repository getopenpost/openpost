<!--
	What can be done with the selected media. It floats over the wall, so choosing
	the first item never moves the pictures under the pointer.
-->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import MediaTagPicker from '#lib/components/media-tag-picker.svelte';
	import type { MediaItem } from '#lib/media-presentation.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { MEDIA_POST_LIMIT, type MediaActions } from './media-actions.svelte';
	import type { MediaLibrary } from './media-library.svelte';

	let {
		library,
		actions,
		trash,
		onTrash
	}: {
		library: MediaLibrary;
		actions: MediaActions;
		trash: boolean;
		onTrash: (items: MediaItem[]) => void;
	} = $props();

	const items = $derived(library.selectedItems());
	const ids = $derived(items.map((item) => item.id));
	const none = $derived(items.length === 0);
	const allFavorite = $derived(!none && items.every((item) => item.is_favorite));
	const cannotPost = $derived(none || items.length > MEDIA_POST_LIMIT);
	const tagState = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const item of items) {
			for (const id of item.tags) counts.set(id, (counts.get(id) ?? 0) + 1);
		}
		const all: string[] = [];
		const some: string[] = [];
		for (const [id, count] of counts) (count === items.length ? all : some).push(id);
		return { all, some };
	});
	const postHelp = $derived(
		none
			? m.tip_select_media_first()
			: cannotPost
				? m.media_use_in_post_limit({ count: MEDIA_POST_LIMIT })
				: ''
	);
	const action = 'shrink-0';

	async function restore(): Promise<void> {
		const selection = library.selection;
		const restored = ids;
		if (!(await actions.restore(restored)) || library.selection !== selection) return;
		for (const id of restored) selection.delete(id);
		if (!selection.size) library.stopSelecting();
	}
</script>

<div
	data-slot="mobile-action-bar"
	role="group"
	aria-label={m.media_selection_actions()}
	class="sticky bottom-4 z-20 mx-auto mt-4 flex w-fit max-w-full flex-wrap items-center gap-1 rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-md max-md:bottom-[calc(var(--mobile-bottom-nav-clearance,0px)+0.75rem)] max-md:w-full"
>
	<Button
		variant="ghost"
		size="icon-sm"
		onclick={() => library.stopSelecting()}
		aria-label={m.media_exit_selection()}
	>
		<ThemeIcon role="close" />
	</Button>
	<span class="pe-1 text-sm font-medium tabular-nums" role="status">
		{items.length === 1 ? m.media_selected_one() : m.common_selected({ count: items.length })}
	</span>
	<Button
		variant="ghost"
		size="sm"
		class="text-muted-foreground max-md:ms-auto"
		onclick={() => library.toggleAll()}
	>
		{library.allSelected ? m.media_deselect_all() : m.common_select_all()}
	</Button>
	<span class="mx-1 h-5 w-px bg-border max-md:hidden" aria-hidden="true"></span>
	<div class="flex min-w-0 flex-wrap gap-1 max-md:w-full">
		{#if trash}
			<Button size="sm" class={[action, 'max-md:flex-1']} disabled={none} onclick={restore}>
				{m.common_restore()}
			</Button>
		{:else}
			<Tip label={postHelp}>
				{#snippet trigger(tipProps)}
					<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<span {...tipProps} tabindex={cannotPost ? 0 : undefined} class="inline-flex shrink-0">
						<Button
							size="sm"
							class={action}
							disabled={cannotPost}
							onclick={() => actions.useInPost(ids)}
						>
							<ThemeIcon role="compose" />
							{m.media_use_in_post()}
						</Button>
					</span>
				{/snippet}
			</Tip>
			{#if !none}
				<MediaTagPicker
					tags={library.tags}
					selectedIds={tagState.all}
					mixedIds={tagState.some}
					canEdit
					variant="ghost"
					label={m.common_tags()}
					class="shrink-0 rounded-md"
					onToggle={(tagID, selected) => actions.setTag(ids, tagID, selected)}
					onCreate={(name) => actions.createTag(name, ids)}
				/>
			{/if}
			<Button
				variant="ghost"
				size="sm"
				class={action}
				disabled={none}
				onclick={() => actions.setFavorite(ids, !allFavorite)}
			>
				<ThemeIcon role="favorite" class={allFavorite ? 'fill-primary text-primary' : ''} />
				<span class="max-sm:sr-only">
					{allFavorite ? m.media_unfavorite() : m.media_favorite()}
				</span>
			</Button>
			<Button
				variant="ghost"
				size="sm"
				class={[action, 'text-destructive hover:text-destructive max-sm:ms-auto']}
				disabled={none}
				onclick={() => onTrash(items)}
			>
				<ThemeIcon role="delete" />
				<span class="max-sm:sr-only">{m.common_delete()}</span>
			</Button>
		{/if}
	</div>
</div>
