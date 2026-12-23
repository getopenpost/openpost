<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatClockTime } from '#lib/relative-time.ts';
	import type { PostCommands } from './post-commands.svelte.ts';
	import PostDays from './post-days.svelte';
	import { postNetworks, type PostItem } from './post-item.ts';
	import PostNetworks from './post-networks.svelte';
	import PostRow from './post-row.svelte';
	import { pastTimeline, postMoment } from './post-timeline.ts';
	import { headlineLabel } from './post-time.ts';

	let {
		posts,
		accounts,
		commands,
		now
	}: { posts: PostItem[]; accounts: SocialAccount[]; commands: PostCommands; now: number } =
		$props();

	const days = $derived(pastTimeline(posts, commands.timeZone, now));
</script>

{#snippet result(post: PostItem)}
	{#if post.publication.headline_metric}
		<span class="text-foreground">{headlineLabel(post.publication.headline_metric)}</span>
	{:else}
		<span aria-hidden="true">-</span><span class="sr-only">{m.posts_not_measured()}</span>
	{/if}
{/snippet}

<PostDays {days} {now}>
	{#snippet row(post)}
		{@const networks = postNetworks(post.destinations, accounts)}
		<PostRow
			{post}
			time={formatClockTime(postMoment(post), commands.timeZone)}
			entries={() => commands.menu(post)}
		>
			{#snippet detail()}
				<span class="mt-1.5 flex items-center gap-3 sm:hidden">
					<span class="relative z-1"><PostNetworks {networks} links /></span>
					{@render result(post)}
				</span>
			{/snippet}
			{#snippet marks()}
				<PostNetworks {networks} links />
			{/snippet}
			{#snippet trailing()}
				<span class="hidden w-32 text-end sm:block">{@render result(post)}</span>
			{/snippet}
		</PostRow>
	{/snippet}
</PostDays>
