<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatClockTime } from '#lib/relative-time.ts';
	import type { PostCommands } from './post-commands.svelte.ts';
	import PostDays from './post-days.svelte';
	import { postNetworks, type PostItem } from './post-item.ts';
	import PostNetworks from './post-networks.svelte';
	import PostReview from './post-review.svelte';
	import PostRow from './post-row.svelte';
	import { nextToGo, postMoment, scheduleTimeline } from './post-timeline.ts';
	import { dayDate, timeUntil } from './post-time.ts';

	let {
		posts,
		accounts,
		commands,
		now,
		complete,
		goingOut
	}: {
		posts: PostItem[];
		accounts: SocialAccount[];
		commands: PostCommands;
		now: number;
		/** Every scheduled post is here, so an empty day really is empty. */
		complete: boolean;
		/** Something is on its way, so today is not empty even with nothing left to plan. */
		goingOut: boolean;
	} = $props();

	const days = $derived(
		scheduleTimeline(posts, commands.timeZone, now, complete).filter(
			(day) => day.posts.length > 0 || day.distance > 0 || !goingOut
		)
	);
	const next = $derived(complete ? nextToGo(posts, now) : '');
</script>

<PostDays {days} {now}>
	{#snippet row(post)}
		{@const lead = post.id === next}
		{@const networks = postNetworks(post.destinations, accounts)}
		<PostRow
			{post}
			{lead}
			time={formatClockTime(postMoment(post), commands.timeZone)}
			entries={() => commands.menu(post)}
		>
			{#snippet detail()}
				{#if lead}
					<span class="font-medium text-primary"
						>{m.posts_goes_out({ when: timeUntil(postMoment(post), now) })}</span
					>
				{/if}
				<PostReview state={post.publication.review_state} after={lead} />
				<span class="mt-1.5 flex sm:hidden"><PostNetworks {networks} /></span>
			{/snippet}
			{#snippet actions()}
				{#if commands.canReschedule(post)}
					<Button
						variant="ghost"
						size="sm"
						class="hidden sm:inline-flex"
						onclick={() => (commands.rescheduling = post)}>{m.compose_reschedule()}</Button
					>
				{/if}
			{/snippet}
			{#snippet marks()}
				<PostNetworks {networks} />
			{/snippet}
		</PostRow>
	{/snippet}
	{#snippet empty(day)}
		<div class="flex min-h-11 items-center gap-3 text-sm text-muted-foreground">
			<span class="flex-1 sm:flex-none">{m.posts_day_empty()}</span>
			{#if commands.canEdit}
				<Button
					variant="ghost"
					size="sm"
					class="gap-1.5 text-muted-foreground hover:text-foreground"
					href={resolveAppPath(`/?date=${day.key}`)}
					aria-label={`${m.compose_add_post()}, ${dayDate(day.date, now)}`}
				>
					<ThemeIcon role="add" class="size-3.5" />{m.compose_add_post()}
				</Button>
			{/if}
		</div>
	{/snippet}
</PostDays>
