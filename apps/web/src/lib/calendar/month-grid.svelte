<script lang="ts">
	import { formatWallClockTime } from '#lib/relative-time.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { shift } from '@openpost/ui/motion';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { MediaQuery } from 'svelte/reactivity';
	import { formatDay } from './calendar-format.ts';
	import type { CalendarDay } from './calendar-days.ts';
	import { dayEntries, isGhost, type CalendarView } from './calendar-view.ts';
	import { CARD_ROW, foldDay, LINE_ROW, ROW_HEIGHT, visibleEntries } from './day-layout.ts';
	import DayNote from './day-note.svelte';
	import MoveGhost from './move-ghost.svelte';
	import PostButton from './post-button.svelte';

	let {
		view,
		days,
		thisWeek,
		ondraftover,
		ondraftdrop
	}: {
		view: CalendarView;
		days: CalendarDay[];
		/** Keys of the days left this week. Their gaps stay visible. */
		thisWeek: ReadonlySet<string>;
		ondraftover: (event: DragEvent) => void;
		ondraftdrop: (event: DragEvent) => void;
	} = $props();

	/** Date row and cell padding. */
	const CELL_CHROME = 38;
	const touch = new MediaQuery('pointer: coarse');
	let height = $state(0);
	const weeks = $derived(days.length / 7);
	const room = $derived(height / weeks - CELL_CHROME);

	function cellOf(event: Event) {
		const target = event.currentTarget;
		return target instanceof HTMLElement
			? (target.closest<HTMLElement>('[data-calendar-day]') ?? target)
			: null;
	}
	function openDay(event: MouseEvent, day: CalendarDay) {
		const cell = cellOf(event);
		if (cell) view.openDay(day, cell);
	}
	/** Posts make room for one that is being moved. Opening or turning the page moves nothing. */
	const settle = () => (view.drag.card ? 160 : 0);
</script>

<section class="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={m.calendar_month_grid()}>
	<div class="grid shrink-0 grid-cols-7">
		{#each days.slice(0, 7) as day (day.key)}
			<div class="truncate px-2 pb-1.5 text-xs font-medium text-muted-foreground">
				{#if view.plan}
					{@const on = view.plan.weekdayOn(day)}
					<button
						type="button"
						class={['weekday', !on && 'off']}
						aria-pressed={on}
						aria-label={m.plan_use_days({ day: formatDay(day.date, { weekday: 'long' }) })}
						onclick={() => view.plan?.toggleWeekday(day)}
					>
						{formatDay(day.date, { weekday: 'short' })}
					</button>
				{:else}
					{formatDay(day.date, { weekday: 'short' })}
				{/if}
			</div>
		{/each}
	</div>
	<div
		bind:clientHeight={height}
		class="month"
		style:grid-template-rows={`repeat(${weeks}, minmax(5.5rem, 1fr))`}
		role="presentation"
		ondragover={ondraftover}
		ondrop={ondraftdrop}
	>
		{#each days as day (day.key)}
			{@const items = view.itemsOn(day.key)}
			{@const entries = dayEntries(view, day.key)}
			{@const notes = view.notesOn(day.key)}
			{@const fold = foldDay(
				entries.length,
				room - (notes.length ? (touch.current ? CARD_ROW : LINE_ROW) : 0),
				touch.current
			)}
			{@const held = entries.findIndex(isGhost)}
			{@const shown = visibleEntries(entries, fold.shown, (entry) =>
				isGhost(entry) || entry.plan ? 2 : entry.state === 'failed' ? 1 : 0
			)}
			{@const hidden = entries.length - shown.length}
			{@const planned = Boolean(view.plan?.covers(day))}
			{@const off = planned && !view.plan?.dayOn(day)}
			{@const slot = day.past || off ? undefined : view.slotsOn(day)[0]}
			{@const offer = slot && hidden === 0 ? view.offer(day, slot) : undefined}
			{@const dayName = formatDay(day.date, { weekday: 'long', month: 'short', day: 'numeric' })}
			<div
				role="group"
				aria-label={dayName}
				data-calendar-day={day.key}
				class={['cell', day.past && 'past', day.today && 'today', off && 'off']}
				data-held={held !== -1 ? '' : undefined}
			>
				<div class="flex h-6 shrink-0 items-center gap-1">
					<button
						type="button"
						class={['date', day.outsideMonth && 'outside']}
						aria-current={day.today ? 'date' : undefined}
						aria-label={m.calendar_view_day_posts({ count: items.length, date: dayName })}
						onclick={(event) => openDay(event, day)}
					>
						<span>
							{day.date.day === 1
								? formatDay(day.date, { month: 'short', day: 'numeric' })
								: day.date.day}
						</span>
					</button>
					{#if planned && view.plan?.weekdayOn(day)}
						<button
							type="button"
							class="add"
							aria-pressed={!off}
							aria-label={m.plan_use_day({ date: dayName })}
							onclick={() => view.plan?.toggleDay(day)}
						>
							<ThemeIcon role={off ? 'add' : 'close'} class="size-4" />
						</button>
					{:else if view.canCreate && !planned && !day.past && (items.length || notes.length)}
						<button
							type="button"
							class="add"
							aria-label={`${m.common_create_post()} ${dayName}`}
							onclick={() => view.create(day, view.slotsOn(day)[0])}
						>
							<ThemeIcon role="add" class="size-4" />
						</button>
					{/if}
				</div>
				<div class="grid min-w-0 gap-0.5">
					{#each shown as entry (entry.key)}
						<div
							animate:shift={{ duration: settle() }}
							class="relative z-1 min-w-0"
							style:height={`${ROW_HEIGHT[fold.variant] - 2}px`}
						>
							{#if isGhost(entry)}
								<MoveGhost target={entry.target} />
							{:else}
								<PostButton {view} item={entry} variant={fold.variant} class="h-full" />
							{/if}
						</div>
					{/each}
					<DayNote {view} notes={notes.slice(0, 1)} more={Math.max(0, notes.length - 1)} />
				</div>
				{#if hidden > 0}
					<button
						type="button"
						class="more"
						aria-label={m.calendar_view_day_posts({ count: items.length, date: dayName })}
						onclick={(event) => openDay(event, day)}
					>
						{m.scratchpad_more_day({ count: hidden })}
					</button>
				{:else if offer && entries.length * ROW_HEIGHT[fold.variant] + LINE_ROW <= room}
					<button
						type="button"
						class="gap open offer"
						aria-haspopup={view.offersMenu(offer) ? 'menu' : undefined}
						aria-label={m.plan_offer_use({
							time: `${dayName}, ${formatWallClockTime(offer.time)}`,
							idea: offer.words
						})}
						onclick={(event) => view.useOffer(offer, event.currentTarget)}
					>
						<ThemeIcon
							role={offer.kind === 'note' ? 'idea' : 'repeat'}
							class="size-3.5 shrink-0"
						/><span class="truncate" dir="auto">{offer.words}</span>
					</button>
				{:else if view.canCreate && !off && !day.past && !entries.length && !notes.length}
					<button
						type="button"
						class="gap"
						class:open={thisWeek.has(day.key)}
						aria-haspopup={slot ? 'menu' : undefined}
						aria-label={`${m.common_create_post()} ${dayName}`}
						onclick={(event) =>
							slot ? view.fill(day, slot, event.currentTarget) : view.create(day)}
					>
						<ThemeIcon role="add" class="size-3.5" />{slot
							? formatWallClockTime(slot)
							: m.common_create_post()}
					</button>
				{/if}
			</div>
		{/each}
	</div>
</section>

<style>
	.month {
		display: grid;
		min-height: 0;
		flex: 1;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		overflow: auto;
		border-block-start: 1px solid var(--border);
	}
	.cell {
		position: relative;
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.25rem;
		overflow: hidden;
		border-block-end: 1px solid var(--border);
		border-inline-end: 1px solid var(--border);
		background: var(--card);
		padding: 0.25rem;
	}
	.cell:nth-child(7n) {
		border-inline-end: 0;
	}
	.cell:nth-last-child(-n + 7) {
		border-block-end: 0;
	}
	.past,
	.off {
		background: transparent;
	}
	.off .date {
		color: var(--muted-foreground);
		font-weight: 400;
		text-decoration: line-through;
	}
	.weekday {
		position: relative;
		border-radius: var(--radius-sm);
		outline: none;
		color: var(--foreground);
	}
	.weekday::after {
		content: '';
		position: absolute;
		inset: -0.5rem;
	}
	.weekday:hover {
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.weekday.off {
		color: var(--muted-foreground);
		text-decoration: line-through;
	}
	.weekday:focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	.offer {
		width: 100%;
		border: 1px dashed color-mix(in oklch, var(--foreground) 24%, var(--border));
	}
	.cell[data-held] {
		background: color-mix(in oklch, var(--primary) 5%, var(--card));
	}
	/* The date opens its day from anywhere in the cell that is not a post. */
	.date {
		display: flex;
		min-width: 1.5rem;
		height: 1.5rem;
		align-items: center;
		outline: none;
		font-size: 0.8125rem;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
	}
	.date::after {
		content: '';
		position: absolute;
		inset: 0;
	}
	.date span {
		display: grid;
		min-width: 1.5rem;
		height: 1.5rem;
		align-items: center;
		border-radius: 999px;
		padding-inline: 0.25rem;
	}
	.date:focus-visible::after {
		box-shadow: inset 0 0 0 2px var(--ring);
	}
	.past .date,
	.outside {
		color: var(--muted-foreground);
		font-weight: 400;
	}
	.today .date span {
		place-items: center;
		background: var(--primary);
		color: var(--primary-foreground);
		font-weight: 600;
	}
	.add,
	.more,
	.gap {
		position: relative;
		z-index: 1;
		border-radius: var(--radius-md);
		outline: none;
		color: var(--muted-foreground);
	}
	:is(.add, .more, .gap):hover {
		background: var(--accent);
		color: var(--accent-foreground);
	}
	:is(.add, .more, .gap):focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	.add {
		display: grid;
		width: 1.5rem;
		height: 1.5rem;
		margin-inline-start: auto;
		place-items: center;
		opacity: 0;
	}
	.more {
		height: 1.125rem;
		align-self: flex-start;
		padding-inline: 0.375rem;
		font-size: 0.8125rem;
		line-height: 1.125rem;
	}
	/* A free day offers its first posting time. Only this week's gaps show without asking. */
	.gap {
		display: flex;
		height: 1.375rem;
		align-items: center;
		gap: 0.25rem;
		padding-inline: 0.375rem;
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
		opacity: 0;
	}
	.gap.open,
	.cell:is(:hover, :focus-within) :is(.add, .gap) {
		opacity: 1;
	}
	/* A finger gets the whole cell for the date and "more", which open the same day. */
	@media (pointer: coarse) {
		.date,
		.more {
			min-height: 0;
		}
		.add {
			display: none;
		}
		.gap {
			height: 2.75rem;
			opacity: 1;
		}
	}
</style>
