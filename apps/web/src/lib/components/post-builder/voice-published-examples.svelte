<script lang="ts">
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { activityPublicationsInfiniteQueryOptions } from '@openpost/query-catalog';
	import { queryAPI } from '#lib/query/api.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import InlineNotice from '#lib/components/inline-notice.svelte';

	let {
		workspaceId,
		disabled,
		selected,
		onPick
	}: {
		workspaceId: string;
		disabled: boolean;
		selected: string[];
		onPick: (text: string, platform: string) => void;
	} = $props();

	let search = $state('');
	const posts = createInfiniteQuery(() =>
		activityPublicationsInfiniteQueryOptions(queryAPI, workspaceId, 'published', {
			limit: 12,
			search
		})
	);
	const choices = $derived.by(() => {
		const seen = new Set<string>();
		const items = [];
		for (const page of posts.data?.pages ?? []) {
			for (const post of page.items) {
				for (const variant of post.renditions ?? []) {
					if (variant.status !== 'published' || seen.has(variant.id)) continue;
					seen.add(variant.id);
					const text = (
						variant.segments?.length
							? variant.segments
									.map((segment) => segment.body)
									.filter(Boolean)
									.join('\n\n')
							: variant.body
					).trim();
					if (text)
						items.push({
							id: variant.id,
							platform: variant.platform,
							account: variant.account?.display_name,
							text
						});
				}
			}
		}
		return items;
	});
</script>

<div class="grid min-w-0 gap-2">
	<p class="text-sm text-muted-foreground">{m.voice_choose_hint()}</p>
	<Input
		type="search"
		aria-label={m.common_search_posts()}
		placeholder={m.common_search_posts()}
		bind:value={search}
		onkeydown={(event) => {
			if (event.key === 'Enter') event.preventDefault();
		}}
	/>
	{#if posts.isPending}
		<p class="text-sm text-muted-foreground">{m.common_loading()}</p>
	{:else if posts.error}
		<InlineNotice tone="error" message={m.activity_failed_posts()}>
			{#snippet actions()}
				<Button type="button" variant="outline" onclick={() => void posts.refetch()}
					>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{:else}
		<div class="grid max-h-72 min-w-0 divide-y overflow-y-auto rounded-lg border">
			{#each choices as item (item.id)}
				<button
					type="button"
					class="min-h-11 min-w-0 px-3 py-2 text-start text-sm hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50"
					disabled={disabled || selected.includes(item.text)}
					onclick={() => onPick(item.text, item.platform)}
				>
					<span class="text-xs text-muted-foreground"
						>{getPlatformName(item.platform)} {item.account ?? ''}</span
					>
					<span class="block [overflow-wrap:anywhere] whitespace-pre-wrap" dir="auto"
						>{item.text}</span
					>
				</button>
			{:else}
				<p class="p-3 text-sm text-muted-foreground">{m.voice_no_posts()}</p>
			{/each}
		</div>
		{#if posts.hasNextPage}
			<Button
				type="button"
				variant="ghost"
				disabled={posts.isFetchingNextPage}
				onclick={() => void posts.fetchNextPage()}>{m.common_load_more()}</Button
			>
		{/if}
	{/if}
</div>
