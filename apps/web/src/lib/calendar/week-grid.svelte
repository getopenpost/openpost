<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { formatClockHour, formatWallClockTime } from '#lib/relative-time.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { formatDay } from './calendar-format.ts';
	import type { CalendarDay } from './calendar-days.ts';
	import { dayEntries, isGhost, type CalendarView } from './calendar-view.ts';
	import { placeInLanes } from './day-layout.ts';
	import DayNote from './day-note.svelte';
	import MoveGhost from './move-ghost.svelte';
	import PostButton from './post-button.svelte';
	import PostStateMark from './post-state-mark.svelte';

	let {
		view,
		days,
		scroller = $bindable(),
		ondraftover,
		ondraftdrop
	}: {
		view: CalendarView;
		days: CalendarDay[];
		scroller?: HTMLElement;
		ondraftover: (event: DragEvent) => void;
		ondraftdrop: (event: DragEvent) => void;
	} = $props();

	const HOUR = 64;
	const POST = 42;
	const touch = new MediaQuery('pointer: coarse');
	const slotHeight = $derived(touch.current ? 44 : 26);
	const hours = Array.from({ length: 24 }, (_, hour) => hour);
	let width = $state(0);
	const maxLanes = $derived(width / 7 > 190 ? 3 : 2);
	const zoneCity = $derived((view.timeZone.split('/').pop() ?? view.timeZone).replaceAll('_', ' '));
	const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
	const longDay = (day: CalendarDay) =>
		formatDay(day.date, { weekday: 'long', month: 'short', day: 'numeric' });

	/** Opens at the working day or an early post, never the middle of the night, and follows now. */
	function showWorkingHours(node: HTMLElement) {
		untrack(() => {
			const first = Math.min(
				8 * 60,
				...days
					.flatMap((day) => view.itemsOn(day.key).map((item) => item.minutes))
					.filter((minutes) => minutes >= 5 * 60)
			);
			const visible = (node.clientHeight / HOUR) * 60;
			const now = days.some((day) => day.today) ? view.nowMinutes : 0;
			const start = now > first + visible * 0.7 ? now - visible / 2 : first;
			node.scrollTop = Math.max(0, (start / 60) * HOUR - 24);
		});
	}

	/** The quarter hour under the pointer; the keyboard gets the hour itself. */
	function createAt(event: MouseEvent, day: CalendarDay, hour: number) {
		const target = event.currentTarget;
		if (!(target instanceof HTMLElement)) return;
		const bounds = target.getBoundingClientRect();
		const quarter = event.detail
			? Math.min(3, Math.max(0, Math.floor(((event.clientY - bounds.top) / bounds.height) * 4)))
			: 0;
		view.create(day, `${String(hour).padStart(2, '0')}:${String(quarter * 15).padStart(2, '0')}`);
	}

	function fill(event: MouseEvent, day: CalendarDay, slot: string) {
		if (event.currentTarget instanceof HTMLElement) view.fill(day, slot, event.currentTarget);
	}

	function openDay(event: MouseEvent, day: CalendarDay) {
		if (event.currentTarget instanceof HTMLElement) view.openDay(day, event.currentTarget);
	}
</script>

<section
	bind:this={scroller}
	{@attach showWorkingHours}
	class="week"
	aria-label={m.calendar_week_grid()}
>
	<div class="heads">
		<div class="zone">{zoneCity}</div>
		{#each days as day (day.key)}
			{@const notes = view.notesOn(day.key)}
			{@const planned = Boolean(view.plan?.covers(day))}
			{@const off = planned && !view.plan?.dayOn(day)}
			<div class={['head', day.past && 'past', day.today && 'today', off && 'off']}>
				<div class="flex items-center">
					<button
						type="button"
						class="date"
						aria-current={day.today ? 'date' : undefined}
						aria-label={m.calendar_view_day_posts({
							count: view.itemsOn(day.key).length,
							date: longDay(day)
						})}
						onclick={(event) => openDay(event, day)}
						>{formatDay(day.date, { weekday: 'short' })}<span>{day.date.day}</span></button
					>
					{#if planned}
						<button
							type="button"
							class="add"
							aria-pressed={!off}
							aria-label={m.plan_use_day({ date: longDay(day) })}
							title={off ? m.plan_day_use() : m.plan_day_skip()}
							onclick={() =>
								view.plan?.weekdayOn(day)
									? view.plan.toggleDay(day)
									: view.plan?.toggleWeekday(day)}
							><ThemeIcon role={off ? 'add' : 'close'} class="size-4" /></button
						>
					{:else if view.canCreate && !day.past}
						<button
							type="button"
							class="add"
							aria-label={`${m.common_create_post()} ${longDay(day)}`}
							onclick={() => view.create(day, view.slotsOn(day)[0])}
							><ThemeIcon role="add" class="size-4" /></button
						>
					{/if}
				</div>
				<DayNote {view} notes={notes.slice(0, 1)} more={Math.max(0, notes.length - 1)} />
			</div>
		{/each}
	</div>
	<div
		class="body"
		style:height={`${24 * HOUR}px`}
		role="presentation"
		ondragover={ondraftover}
		ondrop={ondraftdrop}
	>
		<div class="gutter" aria-hidden="true">
			{#each hours.slice(1) as hour (hour)}
				<span style:top={`${hour * HOUR}px`}>{formatClockHour(hour)}</span>
			{/each}
		</div>
		<div class="columns" bind:clientWidth={width}>
			{#each days as day (day.key)}
				{@const { placed, folds } = placeInLanes(dayEntries(view, day.key), {
					hourHeight: HOUR,
					height: POST,
					maxLanes
				})}
				{@const taken = [...placed, ...folds].map(({ top }) => top)}
				<div
					class={[
						'column',
						day.past && 'past',
						day.today && 'today',
						view.plan?.covers(day) && !view.plan.dayOn(day) && 'past'
					]}
					data-week-column={day.key}
					role="group"
					aria-label={longDay(day)}
				>
					{#each hours as hour (hour)}
						<button
							type="button"
							class="hour"
							style:height={`${HOUR}px`}
							tabindex="-1"
							disabled={!view.canCreate ||
								day.past ||
								(day.today && (hour + 1) * 60 <= view.nowMinutes)}
							aria-label={`${m.common_create_post()} ${day.key} ${formatClockHour(hour)}`}
							onclick={(event) => createAt(event, day, hour)}
						></button>
					{/each}
					{#if view.canCreate}
						{#each view.slotsOn(day) as slot (slot)}
							{@const top = (minutesOf(slot) / 60) * HOUR}
							{#if !taken.some((other) => other < top + slotHeight && other + POST > top)}
								{@const offer = view.offer(day, slot)}
								{#if offer}
									<button
										type="button"
										class="slot offer"
										style:top={`${top}px`}
										style:height={`${slotHeight}px`}
										aria-haspopup={view.offersMenu(offer) ? 'menu' : undefined}
										aria-label={m.plan_offer_use({
											time: `${longDay(day)}, ${formatWallClockTime(slot)}`,
											idea: offer.words
										})}
										onclick={(event) => view.useOffer(offer, event.currentTarget)}
										><ThemeIcon
											role={offer.kind === 'note' ? 'idea' : 'repeat'}
											class="size-3.5 shrink-0"
										/><span class="truncate" dir="auto">{offer.words}</span></button
									>
								{:else}
									<button
										type="button"
										class="slot"
										style:top={`${top}px`}
										style:height={`${slotHeight}px`}
										aria-haspopup="menu"
										aria-label={`${m.compose_schedule_free_slot()} ${longDay(day)} ${formatWallClockTime(slot)}`}
										onclick={(event) => fill(event, day, slot)}
										><ThemeIcon role="add" class="size-3" /><span>{formatWallClockTime(slot)}</span
										></button
									>
								{/if}
							{/if}
						{/each}
					{/if}
					{#each placed as { entry, top, lane, lanes } (entry.key)}
						<div
							class="place"
							style:top={`${top}px`}
							style:height={`${POST}px`}
							style:inset-inline-start={`calc(${(lane / lanes) * 100}% + 2px)`}
							style:width={`calc(${100 / lanes}% - 4px)`}
						>
							{#if isGhost(entry)}<MoveGhost target={entry.target} />
							{:else}<PostButton {view} item={entry} variant="card" week class="h-full" />{/if}
						</div>
					{/each}
					{#each folds as { top, hidden, lanes } (top)}
						{@const failed = hidden.some((entry) => !isGhost(entry) && entry.state === 'failed')}
						<button
							type="button"
							class={['fold place', failed && 'failed']}
							style:top={`${top}px`}
							style:height={`${POST}px`}
							style:inset-inline-start={`calc(${((lanes - 1) / lanes) * 100}% + 2px)`}
							style:width={`calc(${100 / lanes}% - 4px)`}
							aria-label={m.calendar_view_day_posts({
								count: view.itemsOn(day.key).length,
								date: longDay(day)
							})}
							onclick={(event) => openDay(event, day)}
							>{#if failed}<PostStateMark
									state="failed"
									class="me-1 inline size-3 align-[-1px]"
								/>{/if}<span>{m.scratchpad_more_day({ count: hidden.length })}</span></button
						>
					{/each}
					{#if day.today}
						<div
							class="now"
							style:top={`${(view.nowMinutes / 60) * HOUR}px`}
							aria-hidden="true"
						></div>
					{/if}
				</div>
			{/each}
		</div>
	</div>
</section>

<style>
	.week {
		--gutter: 4.25rem;
		position: relative;
		min-height: 0;
		min-width: 0;
		flex: 1;
		overflow: auto;
		overscroll-behavior: contain;
	}
	.heads {
		position: sticky;
		top: 0;
		z-index: 20;
		display: grid;
		grid-template-columns: var(--gutter) repeat(7, minmax(0, 1fr));
		border-block-end: 1px solid var(--border);
		background: var(--background);
	}
	.zone {
		overflow: hidden;
		padding-block: 0.625rem;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.head {
		min-width: 0;
		padding: 0.25rem;
	}
	.date {
		display: flex;
		min-width: 0;
		height: 1.75rem;
		align-items: center;
		gap: 0.375rem;
		border-radius: var(--radius-md);
		outline: none;
		padding-inline: 0.375rem;
		font-size: 0.875rem;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
	}
	:is(.past, .off) .date {
		color: var(--muted-foreground);
		font-weight: 400;
	}
	.off .date {
		text-decoration: line-through;
	}
	.today .date span {
		display: grid;
		min-width: 1.5rem;
		height: 1.5rem;
		place-items: center;
		border-radius: 999px;
		background: var(--primary);
		color: var(--primary-foreground);
		font-weight: 600;
	}
	.add {
		display: grid;
		width: 1.75rem;
		height: 1.75rem;
		margin-inline-start: auto;
		place-items: center;
		border-radius: var(--radius-md);
		outline: none;
		color: var(--muted-foreground);
		opacity: 0;
	}
	.head:is(:hover, :focus-within) .add {
		opacity: 1;
	}
	:is(.date, .add, .slot):hover {
		background: var(--accent);
		color: var(--accent-foreground);
	}
	:is(.date, .add, .slot, .fold, .hour):focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	.body {
		display: grid;
		grid-template-columns: var(--gutter) minmax(0, 1fr);
	}
	.gutter {
		position: relative;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
	}
	.gutter span {
		position: absolute;
		line-height: 1;
		transform: translateY(-50%);
	}
	.columns {
		position: relative;
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
	}
	.column {
		position: relative;
		min-width: 0;
		border-inline-start: 1px solid var(--border);
		background: var(--card);
	}
	.column.past {
		background: transparent;
	}
	.hour {
		display: block;
		width: 100%;
		border-block-end: 1px solid color-mix(in oklch, var(--border) 60%, transparent);
		outline: none;
		cursor: default;
	}
	.hour:enabled:hover {
		background: color-mix(in oklch, var(--accent) 40%, transparent);
	}
	/* A posting time nobody took: a place to fill, not a post. */
	.slot {
		position: absolute;
		inset-inline: 2px;
		display: flex;
		align-items: center;
		gap: 0.25rem;
		border: 1px dashed color-mix(in oklch, var(--muted-foreground) 35%, transparent);
		border-radius: var(--radius-md);
		outline: none;
		background: var(--card);
		padding-inline: 0.375rem;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
	}
	/* The hours beside it already say when. */
	.slot span {
		opacity: 0;
	}
	.slot:is(:hover, :focus-visible, .offer) span {
		opacity: 1;
	}
	.place {
		position: absolute;
		z-index: 2;
		transition:
			inset-inline-start 140ms ease-out,
			width 140ms ease-out;
	}
	.fold {
		border-radius: var(--radius-md);
		outline: none;
		background: var(--muted);
		font-size: 0.8125rem;
		font-weight: 500;
	}
	.fold.failed {
		border: 1px solid color-mix(in oklch, var(--destructive) 55%, transparent);
		background: color-mix(in oklch, var(--destructive) 9%, var(--card));
		color: var(--destructive);
	}
	.fold:hover {
		background: var(--accent);
	}
	.now {
		position: absolute;
		z-index: 3;
		inset-inline: 0;
		height: 2px;
		background: var(--primary);
		pointer-events: none;
		transform: translateY(-1px);
	}
	.now::before {
		content: '';
		position: absolute;
		inset-block-start: -3px;
		inset-inline-start: -4px;
		width: 8px;
		height: 8px;
		border-radius: 999px;
		background: inherit;
	}
	/* The date and the hours below it are the larger targets. */
	@media (pointer: coarse) {
		.add {
			display: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.place {
			transition: none;
		}
	}
</style>
