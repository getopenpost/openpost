<script lang="ts">
	import { filterChip } from '#lib/components/filter-chip.ts';
	import { Button } from '@openpost/ui/components/button';
	import type { MediaTag } from '#lib/media-tags.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';

	let {
		tags,
		selectedIds = [],
		untagged = false,
		canEdit = false,
		onChange,
		onManage
	}: {
		tags: MediaTag[];
		selectedIds?: string[];
		untagged?: boolean;
		canEdit?: boolean;
		onChange: (selectedIds: string[], untagged: boolean) => void;
		onManage?: () => void;
	} = $props();

	function toggle(tagId: string): void {
		onChange(
			selectedIds.includes(tagId)
				? selectedIds.filter((id) => id !== tagId)
				: [...selectedIds, tagId],
			false
		);
	}
</script>

<div
	class="flex min-w-0 flex-wrap items-center gap-1.5"
	role="group"
	aria-label={m.media_filter_by_tag()}
>
	<button
		type="button"
		class={[
			'min-h-8 [@media(pointer:coarse)]:min-h-11',
			filterChip(selectedIds.length === 0 && !untagged)
		]}
		aria-pressed={selectedIds.length === 0 && !untagged}
		onclick={() => onChange([], false)}
	>
		{m.media_all_tags()}
	</button>
	<button
		type="button"
		class={['min-h-8 [@media(pointer:coarse)]:min-h-11', filterChip(untagged)]}
		aria-pressed={untagged}
		onclick={() => onChange([], true)}
	>
		{m.media_untagged()}
	</button>
	{#each tags as tag (tag.id)}
		<button
			type="button"
			class={[
				'min-h-8 max-w-48 [@media(pointer:coarse)]:min-h-11',
				filterChip(selectedIds.includes(tag.id))
			]}
			aria-pressed={selectedIds.includes(tag.id)}
			onclick={() => toggle(tag.id)}
		>
			<ThemeIcon role="tag" class="size-3.5 shrink-0" />
			<span class="truncate">{tag.name}</span>
			<span class="text-xs text-muted-foreground tabular-nums">{tag.item_count}</span>
		</button>
	{/each}
	{#if canEdit && onManage}
		<span class="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden="true"></span>
		<Button
			variant="ghost"
			size="sm"
			class="min-h-8 [@media(pointer:coarse)]:min-h-11"
			onclick={onManage}
		>
			<ThemeIcon role="settings" />
			{m.media_manage_tags()}
		</Button>
	{/if}
</div>
