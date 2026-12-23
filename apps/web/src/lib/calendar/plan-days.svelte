<!-- The planned days one under the other, for calendars too narrow for a grid. -->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { formatWallClockTime } from '#lib/relative-time.ts';
	import type { CalendarDay } from './calendar-days.ts';
	import { formatDay } from './calendar-format.ts';
	import { dayEntries, isGhost, type CalendarView } from './calendar-view.ts';
	import MoveGhost from './move-ghost.svelte';
	import PostButton from './post-button.svelte';

	let { view, days }: { view: CalendarView; days: CalendarDay[] } = $props();

	const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
	const longDay = (day: CalendarDay) =>
		formatDay(day.date, { weekday: 'long', month: 'short', day: 'numeric' });

	function rows(day: CalendarDay) {
		const entries = dayEntries(view, day.key).map((entry) => ({
			key: entry.key,
			minutes: entry.minutes,
			entry,
			slot: ''
		}));
		const taken = entries.map(({ minutes }) => minutes);
		const slots = view
			.slotsOn(day)
			.map((slot) => ({ key: slot, minutes: minutesOf(slot), entry: null, slot }))
			.filter(({ minutes }) => !taken.includes(minutes));
		return [...entries, ...slots].sort((a, b) => a.minutes - b.minutes);
	}
</script>

<div class="grid grid-cols-1 gap-5 pb-4" data-testid="plan-days">
	{#each days as day (day.key)}
		{@const on = view.plan?.dayOn(day) ?? true}
		<section class="day" class:off={!on} data-plan-day={day.key} aria-label={longDay(day)}>
			<div class="flex min-h-11 items-center justify-between gap-2">
				<h2 class="text-base font-semibold">{longDay(day)}</h2>
				{#if view.plan?.covers(day)}
					<Button
						variant="ghost"
						size="sm"
						class="-me-2 text-muted-foreground pointer-coarse:h-11"
						aria-label={`${on ? m.plan_day_skip() : m.plan_day_use()}: ${longDay(day)}`}
						onclick={() =>
							view.plan?.weekdayOn(day) ? view.plan.toggleDay(day) : view.plan?.toggleWeekday(day)}
						>{on ? m.plan_day_skip() : m.plan_day_use()}</Button
					>
				{/if}
			</div>
			<ul class="grid grid-cols-1 gap-1.5">
				{#each rows(day) as { key, minutes, entry, slot } (key)}
					<li data-plan-minutes={minutes}>
						{#if entry && isGhost(entry)}
							<div class="h-11"><MoveGhost target={entry.target} /></div>
						{:else if entry}
							<div class="h-13">
								<PostButton {view} item={entry} variant="card" class="h-full" />
							</div>
						{:else if on}
							{@const offer = view.offer(day, slot)}
							{#if offer}
								<button
									type="button"
									class="free"
									aria-label={m.plan_offer_use({
										time: `${longDay(day)}, ${formatWallClockTime(slot)}`,
										idea: offer.words
									})}
									onclick={(event) => view.useOffer(offer, event.currentTarget)}
								>
									<time>{formatWallClockTime(slot)}</time>
									<ThemeIcon
										role={offer.kind === 'note' ? 'idea' : 'repeat'}
										class="size-4 shrink-0"
									/>
									<span class="truncate" dir="auto">{offer.words}</span>
								</button>
							{:else}
								<button
									type="button"
									class="free"
									aria-haspopup="menu"
									aria-label={m.today_open_time({ time: formatWallClockTime(slot) })}
									onclick={(event) => view.fill(day, slot, event.currentTarget)}
								>
									<ThemeIcon role="add" class="size-3.5" />
									<time>{formatWallClockTime(slot)}</time>
								</button>
							{/if}
						{/if}
					</li>
				{/each}
			</ul>
		</section>
	{/each}
</div>

<style>
	.off h2 {
		color: var(--muted-foreground);
		font-weight: 400;
		text-decoration: line-through;
	}
	.free {
		display: flex;
		width: 100%;
		min-width: 0;
		height: 2.75rem;
		align-items: center;
		gap: 0.5rem;
		border: 1px dashed color-mix(in oklch, var(--foreground) 24%, var(--border));
		border-radius: var(--radius-lg);
		outline: none;
		background: var(--background);
		padding-inline: 0.75rem;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
		text-align: start;
	}
	.free time {
		flex-shrink: 0;
	}
	.free:hover {
		border-color: var(--foreground);
		color: var(--foreground);
	}
	.free:focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
</style>
