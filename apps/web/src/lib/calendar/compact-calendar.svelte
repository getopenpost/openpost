<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { EASE_OUT, reducedMotion } from '@openpost/ui/motion';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatDay } from './calendar-format.ts';
	import type { CalendarDay } from './calendar-days.ts';
	import type { CalendarView } from './calendar-view.ts';
	import DayAgenda from './day-agenda.svelte';

	/** Dates to pick from with the chosen day under them, for calendars too narrow for a grid. */
	let {
		view,
		days,
		selected,
		tabStop,
		label,
		onselect,
		onkeydown,
		onpage
	}: {
		view: CalendarView;
		days: CalendarDay[];
		selected: CalendarDay;
		tabStop: string;
		label: string;
		onselect: (day: CalendarDay) => void;
		onkeydown: (event: KeyboardEvent, day: CalendarDay) => void;
		onpage: (delta: number) => void;
	} = $props();

	const longDay = (day: CalendarDay) =>
		formatDay(day.date, { weekday: 'long', month: 'short', day: 'numeric' });
	const postCount = (count: number) =>
		count === 1 ? m.activity_thread_post_one({ count }) : m.calendar_day_posts_summary({ count });

	const TURN = 48;
	const FLICK = 0.4;
	let dates = $state<HTMLElement>();
	let swipe: { id: number; x: number; y: number; at: number; moving: boolean } | null = null;
	let swiped = false;
	let settling: Animation | undefined;

	function cancelSwipe() {
		settling?.cancel();
		swiped = Boolean(swipe?.moving);
		swipe = null;
		if (dates) dates.style.transform = '';
	}

	function swipeStart(event: PointerEvent) {
		if (!event.isPrimary) return;
		cancelSwipe();
		swiped = false;
		if (event.pointerType === 'mouse') return;
		swipe = {
			id: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			at: event.timeStamp,
			moving: false
		};
	}
	function swipeMove(event: PointerEvent) {
		if (!swipe || event.pointerId !== swipe.id || !dates) return;
		const x = event.clientX - swipe.x;
		if (!swipe.moving) {
			if (Math.abs(x) < 8 || Math.abs(x) < Math.abs(event.clientY - swipe.y)) return;
			swipe.moving = true;
			dates.setPointerCapture(event.pointerId);
		}
		dates.style.transform = `translateX(${x}px)`;
	}
	function swipeEnd(event: PointerEvent) {
		if (!swipe || event.pointerId !== swipe.id || !dates) return;
		const { moving, at, x: startX } = swipe;
		swipe = null;
		if (!moving) return;
		swiped = true;
		const x = event.clientX - startX;
		const speed = Math.abs(x) / Math.max(1, event.timeStamp - at);
		const turn = event.type === 'pointerup' && (Math.abs(x) > TURN || speed > FLICK);
		dates.style.transform = '';
		// Forward is where the text goes next, so it follows the reading direction.
		const rtl = getComputedStyle(dates).direction === 'rtl';
		if (turn) onpage(x < 0 !== rtl ? 1 : -1);
		if (reducedMotion()) return;
		settling = dates.animate(
			[
				{ transform: `translateX(${turn ? -Math.sign(x) * 40 : x}px)`, opacity: turn ? 0 : 1 },
				{ transform: 'none', opacity: 1 }
			],
			{ duration: 220, easing: EASE_OUT }
		);
	}
</script>

<svelte:window
	onblur={cancelSwipe}
	onkeydown={(event) => {
		if (event.key === 'Escape' && swipe) cancelSwipe();
	}}
/>

<section class="grid min-w-0 gap-4" aria-label={label}>
	<div data-testid="calendar-date-picker" class="overflow-hidden">
		<div class="grid grid-cols-7" aria-hidden="true">
			{#each days.slice(0, 7) as day (day.key)}
				<span class="pb-1 text-center text-xs font-medium text-muted-foreground">
					{formatDay(day.date, { weekday: 'short' })}
				</span>
			{/each}
		</div>
		<div
			bind:this={dates}
			class="grid touch-pan-y grid-cols-7"
			role="presentation"
			onpointerdown={swipeStart}
			onpointermove={swipeMove}
			onpointerup={swipeEnd}
			onpointercancel={(event) => {
				if (event.pointerId === swipe?.id) cancelSwipe();
			}}
			onlostpointercapture={(event) => {
				if (event.target === dates && event.pointerId === swipe?.id) cancelSwipe();
			}}
			onclickcapture={(event) => {
				if (swiped && event.detail) event.stopPropagation();
				swiped = false;
			}}
		>
			{#each days as day (day.key)}
				{@const items = view.itemsOn(day.key)}
				{@const notes = view.notesOn(day.key)}
				<button
					type="button"
					data-calendar-date={day.key}
					tabindex={tabStop === day.key ? 0 : -1}
					aria-label={longDay(day)}
					aria-describedby={`calendar-date-count-${day.key}`}
					aria-pressed={selected.key === day.key}
					aria-current={day.today ? 'date' : undefined}
					class={['day', (day.outsideMonth || day.past) && 'quiet', day.today && 'today']}
					onclick={() => onselect(day)}
					onkeydown={(event) => onkeydown(event, day)}
				>
					<span class="number">{day.date.day}</span>
					<span class="marks" aria-hidden="true">
						{#each items.slice(0, 3) as item (item.key)}
							<i data-state={item.state}></i>
						{/each}
						{#if notes.length && items.length < 3}<i data-state="draft"></i>{/if}
					</span>
					<span class="sr-only" id={`calendar-date-count-${day.key}`}>
						{postCount(items.length)}{#if notes.length}
							· {m.scratchpad_calendar_items({ count: notes.length })}
						{/if}
					</span>
				</button>
			{/each}
		</div>
	</div>
	<section
		class="min-w-0 border-t pt-2"
		data-calendar-agenda-day={selected.key}
		aria-label={longDay(selected)}
	>
		<div class="flex min-h-11 flex-wrap items-center justify-between gap-3">
			<h2 class="min-w-0 text-base font-semibold wrap-anywhere">{longDay(selected)}</h2>
			{#if view.canCreate && !selected.past}
				<Button
					variant="outline"
					size="sm"
					class="pointer-coarse:h-11"
					onclick={() => view.create(selected)}
				>
					<ThemeIcon role="add" class="size-4" />{m.common_create_post()}
				</Button>
			{/if}
		</div>
		<div class="-mx-2"><DayAgenda {view} day={selected} /></div>
	</section>
</section>

<style>
	.day {
		position: relative;
		display: flex;
		min-width: 0;
		height: 3rem;
		flex-direction: column;
		align-items: center;
		gap: 0.1875rem;
		border-radius: var(--radius-md);
		outline: none;
		padding-top: 0.125rem;
		font-size: 0.9375rem;
		font-variant-numeric: tabular-nums;
	}
	.number {
		display: grid;
		width: 2.125rem;
		height: 2.125rem;
		place-items: center;
		border-radius: 999px;
	}
	.quiet {
		color: var(--muted-foreground);
	}
	.today .number {
		color: var(--primary);
		font-weight: 700;
	}
	.day[aria-pressed='true'] .number {
		background: var(--primary);
		color: var(--primary-foreground);
		font-weight: 600;
	}
	.day:focus-visible {
		box-shadow: inset 0 0 0 2px var(--ring);
	}
	.marks {
		display: flex;
		height: 0.3125rem;
		align-items: center;
		gap: 0.125rem;
	}
	.marks i {
		width: 0.3125rem;
		height: 0.3125rem;
		border-radius: 999px;
		background: var(--foreground);
	}
	.marks [data-state='published'] {
		background: color-mix(in oklch, var(--muted-foreground) 60%, transparent);
	}
	.marks [data-state='draft'] {
		border: 1px solid var(--muted-foreground);
		background: transparent;
	}
	.marks [data-state='retrying'] {
		width: 0.625rem;
		background: var(--warning-foreground);
	}
	.marks [data-state='failed'] {
		width: 0.625rem;
		background: var(--destructive);
	}
</style>
