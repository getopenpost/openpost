<script lang="ts">
	import type { Snippet } from 'svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PostItem } from './post-item.ts';
	import PostSection from './post-section.svelte';
	import { dayDate, dayName } from './post-time.ts';
	import type { TimelineDay } from './post-timeline.ts';

	let {
		days,
		now,
		row,
		empty
	}: {
		days: TimelineDay[];
		now: number;
		row: Snippet<[PostItem]>;
		/** What an empty day says. Only the schedule has them. */
		empty?: Snippet<[TimelineDay]>;
	} = $props();
</script>

{#each days as day (day.key)}
	{@const name = dayName(day.distance)}
	{@const date = dayDate(day.date, now)}
	{@const count =
		day.posts.length > 1 ? m.calendar_day_posts_summary({ count: day.posts.length }) : ''}
	<PostSection title={name || date} empty={!day.posts.length}>
		{#snippet note()}{[name && date, count].filter(Boolean).join(' · ')}{/snippet}
		{#if day.posts.length}
			<ItemList>
				{#each day.posts as post (post.id)}{@render row(post)}{/each}
			</ItemList>
		{:else}
			{@render empty?.(day)}
		{/if}
	</PostSection>
{/each}
