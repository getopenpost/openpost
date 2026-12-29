<!-- Tags as one toolbar menu: tick any number, or show what has no tag yet. -->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { formatCompactCount } from '#lib/format-number.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { MediaLibrary } from './media-library.svelte';

	let {
		library,
		canEdit,
		class: className = '',
		onManage
	}: {
		library: MediaLibrary;
		canEdit: boolean;
		class?: string;
		onManage: () => void;
	} = $props();

	const chosen = $derived(new Set(library.discovery.tagIDs));
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline" class={className}>
				{m.common_tags()}
				<ThemeIcon role="chevron-down" class="size-4 text-muted-foreground" />
			</Button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content
		align="start"
		class="max-h-80 w-60 max-w-[calc(100vw-1rem)] overflow-y-auto"
	>
		{#if library.tags.length === 0}
			<p class="px-2 py-1.5 text-sm text-muted-foreground">{m.media_no_tags()}</p>
		{:else}
			{#each library.tags as tag (tag.id)}
				<DropdownMenu.CheckboxItem
					checked={chosen.has(tag.id)}
					closeOnSelect={false}
					onCheckedChange={() => library.toggleTag(tag.id)}
				>
					<span class="min-w-0 flex-1 truncate"><bdi>{tag.name}</bdi></span>
					<span class="text-xs text-muted-foreground tabular-nums">
						{formatCompactCount(tag.item_count)}
					</span>
				</DropdownMenu.CheckboxItem>
			{/each}
			<DropdownMenu.Separator />
			<DropdownMenu.CheckboxItem
				checked={library.discovery.untagged}
				closeOnSelect={false}
				onCheckedChange={(checked) => library.setTagFilter([], checked)}
			>
				{m.media_untagged()}
			</DropdownMenu.CheckboxItem>
		{/if}
		{#if canEdit}
			<DropdownMenu.Separator />
			<DropdownMenu.Item onSelect={onManage}>{m.media_manage_tags()}</DropdownMenu.Item>
		{/if}
	</DropdownMenu.Content>
</DropdownMenu.Root>
