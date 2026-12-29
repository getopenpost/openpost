<script lang="ts">
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { activityPublicationsInfiniteQueryOptions } from '@openpost/query-catalog';
	import { queryAPI } from '#lib/query/api.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SectionLoading from '#lib/components/section-loading.svelte';

	let {
		workspaceId,
		disabled,
		selected,
		onPick
	}: {
		workspaceId: string;
		disabled: boolean;
		selected: string[];
		onPick: (text: string, platform?: string) => void;
	} = $props();

	let search = $state('');
	const posts = createInfiniteQuery(() =>
		activityPublicationsInfiniteQueryOptions(queryAPI, workspaceId, 'published', {
			limit: 12,
			search
		})
	);
	const choices = $derived.by(() => {
		// A cross-post is one writing sample. Keep different wording on the same post selectable.
		const items = new Map<string, { text: string; platforms: Set<string>; labels: Set<string> }>();
		for (const page of posts.data?.pages ?? []) {
			for (const post of page.items) {
				for (const variant of post.renditions ?? []) {
					if (variant.status !== 'published') continue;
					const text = (
						variant.segments?.length
							? variant.segments
									.map((segment) => segment.body)
									.filter(Boolean)
									.join('\n\n')
							: variant.body
					).trim();
					if (!text) continue;
					let item = items.get(text);
					if (!item) {
						item = { text, platforms: new Set<string>(), labels: new Set<string>() };
						items.set(text, item);
					}
					item.platforms.add(variant.platform);
					item.labels.add(
						[getPlatformName(variant.platform), variant.account?.display_name]
							.filter(Boolean)
							.join(' ')
					);
				}
			}
		}
		return Array.from(items.values(), ({ text, platforms, labels }) => ({
			text,
			platforms: [...platforms],
			label: [...labels].join(' · ')
		}));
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
		<SectionLoading rows={3} />
	{:else if posts.error}
		<InlineNotice tone="error" message={m.activity_failed_posts()}>
			{#snippet actions()}
				<Button type="button" variant="outline" onclick={() => void posts.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else}
		<div class="max-h-80 min-w-0 divide-y overflow-y-auto rounded-lg border bg-card">
			{#each choices as item (item.text)}
				<button
					type="button"
					class="grid w-full min-w-0 gap-1 px-3 py-2.5 text-start text-sm hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50"
					disabled={disabled || selected.includes(item.text)}
					onclick={() =>
						onPick(item.text, item.platforms.length === 1 ? item.platforms[0] : undefined)}
				>
					<span class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
						{#each item.platforms.slice(0, 3) as platform (platform)}
							<PlatformIcon {platform} class="size-3.5 shrink-0" />
						{/each}
						<TruncatedText text={item.label} />
					</span>
					<span
						class="line-clamp-3 min-w-0 text-ui-start wrap-anywhere whitespace-normal"
						dir="auto"
					>
						{item.text}
					</span>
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
				onclick={() => void posts.fetchNextPage()}
			>
				{m.common_load_more()}
			</Button>
		{/if}
	{/if}
</div>
