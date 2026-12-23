<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { createFreeTimes } from '#lib/calendar/free-times.svelte.ts';
	import SlotMenu from '#lib/calendar/slot-menu.svelte';
	import { workspaceClock } from '#lib/components/compose/schedule-timezone.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { goto } from '$app/navigation';
	import { formatClockTime, formatWallClockTime } from '#lib/relative-time.ts';
	import type { PostCommands } from './post-commands.svelte.ts';
	import PostDays from './post-days.svelte';
	import { postNetworks, type PostItem } from './post-item.ts';
	import PostNetworks from './post-networks.svelte';
	import PostReview from './post-review.svelte';
	import PostRow from './post-row.svelte';
	import { GAP_DAYS, nextToGo, postMoment, scheduleTimeline } from './post-timeline.ts';
	import { dayDate, timeUntil } from './post-time.ts';

	let {
		posts,
		accounts,
		commands,
		now,
		knownUntil,
		goingOut
	}: {
		posts: PostItem[];
		accounts: SocialAccount[];
		commands: PostCommands;
		now: number;
		/** Up to when the schedule is loaded without gaps, so an empty day before it really is empty. */
		knownUntil: number;
		/** Something is on its way, so today is not empty even with nothing left to plan. */
		goingOut: boolean;
	} = $props();

	const days = $derived(
		scheduleTimeline(posts, commands.timeZone, now, knownUntil).filter(
			(day) => day.posts.length > 0 || day.distance > 0 || !goingOut
		)
	);
	const next = $derived(knownUntil > 0 ? nextToGo(posts, now) : '');

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const today = $derived(workspaceClock(commands.timeZone, new Date(now)).date);
	const freeTimes = createFreeTimes(
		() => ({
			workspaceId,
			from: today.toString(),
			to: today.add({ days: GAP_DAYS - 1 }).toString(),
			enabled: commands.canSchedule && days.some((day) => !day.posts.length)
		}),
		() => now
	);
	let slotMenu = $state<SlotMenu>();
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
		{@const slot = freeTimes.on(day.key)[0]}
		<div class="relative flex min-h-11 items-center gap-3 text-sm text-muted-foreground">
			<span class={commands.canEdit ? 'max-sm:sr-only' : ''}>{m.posts_day_empty()}</span>
			{#if commands.canEdit && slot}
				<Button
					variant="ghost"
					size="sm"
					class="ms-auto gap-1.5 text-muted-foreground tabular-nums hover:text-foreground sm:ms-0"
					aria-haspopup="menu"
					aria-label={`${m.compose_add_post()}, ${dayDate(day.date, now)}, ${formatWallClockTime(slot)}`}
					onclick={(event) =>
						slotMenu?.show({ date: day.date, time: slot, anchor: event.currentTarget })}
				>
					<ThemeIcon role="add" class="size-3.5" />{formatWallClockTime(slot)}
				</Button>
			{:else if commands.canEdit}
				<Button
					variant="ghost"
					size="sm"
					class="ms-auto gap-1.5 text-muted-foreground hover:text-foreground sm:ms-0"
					href={resolveAppPath(`/?date=${day.key}`)}
					aria-label={`${m.compose_add_post()}, ${dayDate(day.date, now)}`}
				>
					<ThemeIcon role="add" class="size-3.5" />{m.compose_add_post()}
				</Button>
			{/if}
		</div>
	{/snippet}
</PostDays>

<SlotMenu
	bind:this={slotMenu}
	{workspaceId}
	timeZone={commands.timeZone}
	enabled={commands.canSchedule}
	oncreate={({ date, time }) => void goto(resolveAppPath(`/?date=${date}&time=${time}`))}
/>
