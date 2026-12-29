<!-- The day as a line. Wide screens read it from left to right, phones from top to bottom. -->
<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { parseDate } from '@internationalized/date';
	import type { Today } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { CalendarDrag, type MoveTarget } from '#lib/calendar/calendar-drag.svelte.ts';
	import type { CalendarDay } from '#lib/calendar/calendar-days.ts';
	import type { CalendarItem } from '#lib/calendar/calendar-item.ts';
	import MoveCard from '#lib/calendar/move-card.svelte';
	import SlotMenu from '#lib/calendar/slot-menu.svelte';
	import {
		isSchedulableInstant,
		workspaceClock,
		workspaceScheduleToISO
	} from '#lib/components/compose/schedule-timezone.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatClockHour, formatClockTime, formatWallClockTime } from '#lib/relative-time.ts';
	import type { PostCommands } from '../publications/post-commands.svelte.ts';
	import { postItem, type Publication } from '../publications/post-item.ts';
	import { nextToGo } from '../publications/post-timeline.ts';
	import DayCard from './day-card.svelte';
	import { DAY, dayStart, minutesAt, placeOf, rows, snap, STEP, type Anchor } from './day-scale.ts';
	import { clock, dayStops, looseDraft, type FreeStop, type Stop } from './day.ts';

	let {
		today,
		workspaceId,
		accounts,
		commands,
		now,
		requiresReview,
		randomDelay,
		onmove,
		onplace,
		onwrite
	}: {
		today: Today;
		workspaceId: string;
		accounts: SocialAccount[];
		commands: PostCommands;
		now: number;
		requiresReview: boolean;
		randomDelay: number;
		/** A post with a time gets another one. */
		onmove: (publication: Publication, at: string, label: string) => Promise<void>;
		/** A draft gets its first time. */
		onplace: (draft: Publication, at: string, label: string) => Promise<void>;
		onwrite: (date: string, time: string) => void;
	} = $props();

	const CARD = 216;
	const CARD_HEIGHT = 120;
	const FREE = 104;
	const ROW = CARD_HEIGHT + 12;
	const TOP = 44;
	const REACH = 140;

	let shown = $state<0 | 1>(0);
	let width = $state(0);
	let line = $state<HTMLElement>();
	let slotMenu = $state<SlotMenu>();
	let slotsWanted = $state(false);

	const vertical = $derived(width > 0 && width < 640);
	// A move is local to this line until confirmed. A failed save must not leave
	// a tentative time in the cache or make a draft look ready to schedule.
	const pending = new SvelteMap<string, string>();
	const days = $derived.by(() => {
		const days = today.days ?? [];
		if (!pending.size) return days;
		return days.map((day) => {
			const posts = [...(day.posts ?? [])];
			for (const draft of today.drafts ?? []) {
				const at = Date.parse(pending.get(draft.id) ?? '');
				if (at >= Date.parse(day.starts_at) && at < Date.parse(day.ends_at)) posts.push(draft);
			}
			return {
				...day,
				posts: posts.map((post) => {
					const at = pending.get(post.id);
					return at ? { ...post, scheduled_at: at } : post;
				})
			};
		});
	});
	const day = $derived(days[shown] ?? days[0]);
	const context = $derived({
		timeZone: today.timezone,
		accounts,
		canEdit: commands.canSchedule,
		requiresReview,
		now
	});
	/** One post is next, whichever day is shown. */
	const next = $derived(
		nextToGo(
			days.flatMap(({ posts }) => (posts ?? []).map(postItem)),
			now
		)
	);
	const stops = $derived.by(() => {
		const stops = day ? dayStops(day, context, next) : [];
		for (const stop of stops)
			if (stop.kind === 'post' && pending.has(stop.item.id)) stop.item.movable = false;
		return stops;
	});
	const drafts = $derived((today.drafts ?? []).filter(({ id }) => !pending.has(id)));
	const isToday = $derived(shown === 0);
	const nowMinutes = $derived(workspaceClock(today.timezone, new Date(now)).minutes);
	const start = $derived(
		dayStart([...stops.map(({ minutes }) => minutes), ...(isToday ? [nowMinutes] : [])])
	);
	const scale = $derived<Anchor[]>([
		{ minutes: start, at: 0 },
		{ minutes: DAY, at: width }
	]);
	/** An hour starts at its place and the bold times sit over theirs, so the start needs more room. */
	const covered = (hour: number, time: number) => hour > time - 96 && hour < time + 44;
	const hours = $derived.by(() => {
		const every = (DAY - start) / 60 > 18 ? 3 : 2;
		const first = Math.ceil(start / 60 / every) * every;
		return Array.from(
			{ length: Math.ceil((24 - first) / every) },
			(_, index) => first + index * every
		);
	});
	const places = $derived.by(() => {
		const boxes = stops.map((stop) => {
			const size = stop.kind === 'free' ? FREE : CARD;
			const x = placeOf(scale, stop.minutes);
			return { x, left: Math.min(Math.max(0, x - 16), Math.max(0, width - size)), width: size };
		});
		// Posts stay next to the line; the openings take the room that is left.
		const order = [...boxes.keys()].sort(
			(a, b) => Number(stops[a].kind === 'free') - Number(stops[b].kind === 'free') || a - b
		);
		const lanes = rows(order.map((index) => boxes[index]));
		const byStop: number[] = [];
		order.forEach((index, position) => (byStop[index] = lanes[position]));
		return boxes.map((box, index) => ({ ...box, row: byStop[index] }));
	});
	const height = $derived(
		Math.max(
			TOP + CARD_HEIGHT / 2,
			...places.map(
				({ row }, index) => TOP + row * ROW + (stops[index].kind === 'free' ? 36 : CARD_HEIGHT)
			)
		) + 16
	);
	/** On a phone the present is one more row, between what happened and what comes. */
	const nowIndex = $derived(
		isToday ? stops.filter((stop) => Date.parse(stop.at) <= now).length : -1
	);

	/** Where every minute sits, fixed when the drag starts so the ground does not move under it. */
	let anchors: Anchor[] = [];
	let grab = 0;

	function measure(): Anchor[] {
		if (!vertical || !line) return scale;
		const top = line.getBoundingClientRect().top;
		const found = [...line.querySelectorAll<HTMLElement>('[data-day-row]')].map((row) => {
			const box = row.getBoundingClientRect();
			return {
				minutes: Number(row.dataset.dayRow),
				at: box.top - top + Math.min(24, box.height / 2)
			};
		});
		const last = found.at(-1);
		return [
			...(found[0]?.minutes === 0 ? [] : [{ minutes: start, at: 0 }]),
			...found,
			{ minutes: DAY, at: (last?.at ?? 0) + 96 }
		];
	}

	const along = (point: { x: number; y: number }, box: DOMRect) =>
		vertical ? point.y - box.top : point.x - box.left;

	function target(minutes: number, item: CalendarItem): MoveTarget | null {
		if (!day) return null;
		const time = clock(minutes);
		const at = workspaceScheduleToISO(parseDate(day.date), time, today.timezone);
		if (!at || at === item.occursAt || !isSchedulableInstant(at, randomDelay, Date.now()))
			return null;
		const date: CalendarDay = {
			date: parseDate(day.date),
			key: day.date,
			outsideMonth: false,
			today: isToday,
			past: false
		};
		return { day: date, minutes, at, label: formatClockTime(at, today.timezone) };
	}

	const freeMinutes = $derived(
		stops.flatMap((stop) => (stop.kind === 'free' ? [stop.minutes] : []))
	);
	const drag = new CalendarDrag({
		resolve: (item, point) => {
			const box = line?.getBoundingClientRect();
			if (!box) return null;
			const away = vertical
				? Math.max(box.left - point.x, point.x - box.right)
				: Math.max(box.top - point.y, point.y - box.bottom);
			if (away > (vertical ? 24 : REACH / 4)) return null;
			const at = along(point, box) - grab;
			const reach = Math.abs(minutesAt(anchors, at + 14) - minutesAt(anchors, at - 14)) / 2;
			return target(snap(minutesAt(anchors, at), freeMinutes, reach), item);
		},
		step: (item, from, key) => {
			const way = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
			const loose = item.key.startsWith('draft:');
			let minutes = from?.minutes ?? (loose ? (isToday ? nowMinutes : 9 * 60) : item.minutes);
			minutes = way > 0 ? Math.floor(minutes / STEP) * STEP : Math.ceil(minutes / STEP) * STEP;
			for (minutes += way * STEP; minutes >= 0 && minutes < DAY; minutes += way * STEP) {
				const next = target(minutes, item);
				if (next) return next;
			}
			return from;
		},
		drop: (item, target) => void drop(item, target),
		chip: (key) =>
			document.querySelector<HTMLElement>(`[data-day-key="${CSS.escape(key)}"]`) ??
			document.querySelector<HTMLElement>(
				`[data-day-key="${CSS.escape(key.replace(/^draft:/, 'publication:'))}"]`
			),
		scroller: () => line?.closest<HTMLElement>('[data-shell-scroll], main') ?? undefined
	});
	onDestroy(() => drag.destroy());

	async function drop(item: CalendarItem, { at, label }: MoveTarget) {
		if (pending.has(item.id)) return;
		const draft = drafts.find(({ id }) => `draft:${id}` === item.key);
		const stop = stops.find(({ key }) => key === item.key);
		const post = draft ?? (stop?.kind === 'post' ? stop.post.publication : undefined);
		if (!post) return;
		pending.set(item.id, at);
		try {
			await (draft ? onplace : onmove)(post, at, label);
		} finally {
			pending.delete(item.id);
		}
	}

	function press(event: PointerEvent, item: CalendarItem, stop?: Stop) {
		const box = line?.getBoundingClientRect();
		if (!box) return;
		anchors = measure();
		// A card keeps its distance to the pointer; a draft lands where the pointer is.
		grab = stop
			? along({ x: event.clientX, y: event.clientY }, box) - placeOf(anchors, stop.minutes)
			: 0;
		drag.press(event, item);
	}

	function arrows(event: KeyboardEvent) {
		if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
		const way = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
		const from =
			event.target instanceof Element ? event.target.closest<HTMLElement>('[data-day-stop]') : null;
		if (!way || !from || !line) return;
		const all = [...line.querySelectorAll<HTMLElement>('[data-day-stop]')];
		const next = all[all.indexOf(from) + way];
		event.preventDefault();
		next?.focus();
	}

	function show(next: 0 | 1) {
		if (next === shown || !days[next]) return;
		drag.cancel(false);
		shown = next;
	}

	let swipe: { x: number; y: number } | undefined;
	function swipeEnd(event: TouchEvent & { currentTarget: HTMLElement }) {
		const from = swipe;
		swipe = undefined;
		const touch = event.changedTouches[0];
		if (!from || !touch || drag.item || drag.card) return;
		const across = touch.clientX - from.x;
		if (Math.abs(across) < 64 || Math.abs(touch.clientY - from.y) > 40) return;
		const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
		show(across < 0 !== rtl ? 1 : 0);
	}

	async function openSlot(anchor: HTMLElement, stop: FreeStop) {
		slotsWanted = true;
		await tick();
		slotMenu?.show({ date: parseDate(day.date), time: stop.time, anchor });
	}

	const markerPlace = $derived(drag.target ? placeOf(anchors, drag.target.minutes) : 0);
</script>

{#snippet free(stop: FreeStop)}
	<button
		type="button"
		class="free"
		data-day-stop
		aria-label={m.today_open_time({ time: formatWallClockTime(stop.time) })}
		onclick={(event) => openSlot(event.currentTarget, stop)}
	>
		<ThemeIcon role="add" class="size-3.5" />{formatWallClockTime(stop.time)}
	</button>
{/snippet}

{#snippet stopContent(stop: Stop)}
	{#if stop.kind === 'free'}
		{@render free(stop)}
	{:else}
		<DayCard
			{stop}
			{accounts}
			timeZone={today.timezone}
			{now}
			{drag}
			entries={() => commands.menu(stop.post)}
			onkeys={(event) => {
				if (!drag.item && event.altKey) anchors = measure();
				drag.keydown(event, stop.item);
			}}
			onpress={(event) => press(event, stop.item, stop)}
		/>
	{/if}
{/snippet}

<section
	class="touch-pan-y"
	aria-labelledby="today-day"
	ontouchstart={(event) => (swipe = { x: event.touches[0].clientX, y: event.touches[0].clientY })}
	ontouchend={swipeEnd}
>
	<div class="mb-3 flex min-h-9 items-center justify-between gap-3">
		<h2 id="today-day" class="text-base font-semibold" aria-live="polite">
			{isToday ? m.common_today() : m.common_tomorrow()}
		</h2>
		{#if days.length > 1}
			<Button variant="ghost" size="sm" class="-me-2" onclick={() => show(isToday ? 1 : 0)}>
				{#if !isToday}<ThemeIcon role="chevron-left" class="size-4" />{/if}
				{isToday ? m.common_tomorrow() : m.common_today()}
				{#if isToday}<ThemeIcon role="chevron-right" class="size-4" />{/if}
			</Button>
		{/if}
	</div>

	<div bind:clientWidth={width}>
		{#key day?.date}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				bind:this={line}
				role="group"
				aria-label={m.today_line_label()}
				class={['line', vertical ? 'vertical' : 'horizontal']}
				dir={vertical ? undefined : 'ltr'}
				style:height={vertical || !width ? undefined : `${height}px`}
				data-testid="today-line"
				onkeydown={arrows}
			>
				{#if vertical}
					{#each stops as stop, index (stop.key)}
						{#if index === nowIndex}{@render nowRow()}{/if}
						<div class="stop" class:past={Date.parse(stop.at) <= now} data-day-row={stop.minutes}>
							<span class="dot" aria-hidden="true"></span>
							<div class="min-w-0 flex-1">{@render stopContent(stop)}</div>
						</div>
					{/each}
					{#if nowIndex === stops.length}{@render nowRow()}{/if}
					{#if drag.target}
						<span class="marker" style:top={`${markerPlace}px`} aria-hidden="true">
							<span>{drag.target.label}</span>
						</span>
					{/if}
				{:else if width}
					<span class="track" aria-hidden="true"></span>
					{#if isToday}
						<span
							class="track done"
							style:width={`${placeOf(scale, nowMinutes)}px`}
							aria-hidden="true"
						></span>
					{/if}
					{#each hours as hour (hour)}
						{@const x = placeOf(scale, hour * 60)}
						<!-- The present and a post in hand say their own time. -->
						<span
							class="hour"
							class:hidden={(isToday && covered(x, placeOf(scale, nowMinutes))) ||
								(drag.target && covered(x, markerPlace))}
							style:left={`${x}px`}
							aria-hidden="true"
						>
							{formatClockHour(hour)}
						</span>
					{/each}
					{#each stops as stop, index (stop.key)}
						{@const place = places[index]}
						<span
							class="stem"
							style:left={`${place.x}px`}
							style:height={`${TOP - 26 + place.row * ROW}px`}
							aria-hidden="true"
						></span>
						<div
							class="place"
							class:slot={stop.kind === 'free'}
							style:left={`${place.left}px`}
							style:top={`${TOP + place.row * ROW}px`}
							style:width={`${place.width}px`}
							style:height={stop.kind === 'free' ? undefined : `${CARD_HEIGHT}px`}
						>
							{@render stopContent(stop)}
						</div>
					{/each}
					{#if isToday}
						<span class="now" style:left={`${placeOf(scale, nowMinutes)}px`}>
							<span>{formatClockTime(new Date(now), today.timezone)}</span>
						</span>
					{/if}
					{#if drag.target}
						<span class="marker" style:left={`${markerPlace}px`} aria-hidden="true">
							<span>{drag.target.label}</span>
						</span>
					{/if}
				{/if}
			</div>
		{/key}
		{#if day && stops.length === 0}
			<p class="-mt-14 pb-6 text-sm text-muted-foreground max-sm:mt-0 max-sm:pb-4">
				{m.today_nothing_planned()}
			</p>
		{/if}
	</div>

	{#if commands.canSchedule && drafts.length > 0}
		<div class="mt-2 flex items-baseline gap-2 text-sm" data-testid="today-drafts">
			<h3 class="font-medium">{m.common_drafts()}</h3>
			<span class="text-xs text-muted-foreground">{m.today_drafts_hint()}</span>
		</div>
		<ul class="strip no-scrollbar">
			{#each drafts as draft (draft.id)}
				{@const item = looseDraft(draft, context)}
				{#if item}
					<li class="shrink-0">
						<a
							href={resolveAppPath(item.href)}
							class="chip"
							class:moving={drag.item?.key === item.key}
							draggable="false"
							data-day-key={item.key}
							aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
							onpointerdown={(event) => press(event, item)}
							onkeydown={(event) => {
								anchors = measure();
								drag.keydown(event, item);
							}}
							onblur={() => drag.blur(item)}
							ondragstart={(event) => event.preventDefault()}
						>
							<span class="truncate" dir="auto">{item.title}</span>
							<span
								class="flex shrink-0 gap-1 text-muted-foreground [&_svg]:size-3.5"
								aria-hidden="true"
							>
								{#each item.platforms.slice(0, 3) as platform (platform)}
									<PlatformIcon {platform} />
								{/each}
							</span>
						</a>
					</li>
				{/if}
			{/each}
		</ul>
	{/if}
</section>

{#snippet nowRow()}
	<div class="stop present" data-day-row={nowMinutes}>
		<span class="dot" aria-hidden="true"></span>
		<span class="now-label">{formatClockTime(new Date(now), today.timezone)}</span>
	</div>
{/snippet}

<MoveCard {drag} time="" />
<div class="sr-only" role="status">
	{drag.item && drag.target ? m.calendar_move_target({ date: drag.target.label }) : ''}
</div>
<SlotMenu
	bind:this={slotMenu}
	{workspaceId}
	timeZone={today.timezone}
	enabled={slotsWanted}
	oncreate={({ date, time }) => onwrite(date.toString(), time)}
/>

<style>
	.line {
		position: relative;
		transition: opacity 200ms ease-out;
		@starting-style {
			opacity: 0;
		}
	}
	.track {
		position: absolute;
		inset-inline: 0;
		top: 26px;
		height: 1px;
		background: var(--border);
	}
	.track.done {
		right: auto;
		height: 2px;
		background: color-mix(in oklch, var(--foreground) 45%, transparent);
	}
	.hour {
		position: absolute;
		top: 0;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
		line-height: 1.25rem;
		white-space: nowrap;
	}
	.stem {
		position: absolute;
		top: 26px;
		width: 1px;
		background: var(--border);
	}
	.place {
		position: absolute;
		z-index: 1;
		transition:
			left 200ms ease-out,
			top 200ms ease-out;
	}
	.free {
		display: inline-flex;
		width: 100%;
		height: 2.25rem;
		align-items: center;
		justify-content: center;
		gap: 0.375rem;
		border: 1px dashed color-mix(in oklch, var(--foreground) 24%, var(--border));
		border-radius: var(--radius-lg);
		background: var(--background);
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
		outline: none;
		white-space: nowrap;
		transition:
			border-color 160ms ease-out,
			color 160ms ease-out;
	}
	.vertical .free {
		justify-content: start;
		padding-inline: 0.75rem;
	}
	.free:hover {
		border-color: var(--foreground);
		color: var(--foreground);
	}
	.free:focus-visible,
	.chip:focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	.now,
	.horizontal .marker {
		position: absolute;
		z-index: 2;
		top: 20px;
		width: 2px;
		height: 14px;
		margin-left: -1px;
		border-radius: 1px;
		background: var(--primary);
		pointer-events: none;
	}
	.now > span,
	.horizontal .marker > span {
		position: absolute;
		bottom: 100%;
		left: 50%;
		translate: -50% 0;
		font-size: 0.8125rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		line-height: 1.25rem;
		white-space: nowrap;
	}
	/* It runs behind the cards; only its time stands in front. */
	.horizontal .marker {
		z-index: 0;
		height: calc(100% - 20px);
		background: repeating-linear-gradient(var(--primary) 0 4px, transparent 4px 8px);
	}
	.marker > span {
		border-radius: var(--radius-sm);
		background: var(--foreground);
		padding-inline: 0.375rem;
		color: var(--background);
	}
	.vertical .marker {
		position: absolute;
		inset-inline: 0;
		height: 0;
		border-top: 2px dashed var(--primary);
		pointer-events: none;
	}
	.vertical .marker > span {
		position: absolute;
		inset-inline-end: 0;
		bottom: 4px;
		font-size: 0.8125rem;
		font-weight: 600;
		line-height: 1.375rem;
	}
	.stop {
		position: relative;
		display: flex;
		gap: 0.75rem;
		padding-block-end: 0.625rem;
	}
	.stop::before {
		position: absolute;
		inset-block: 1.125rem -1.125rem;
		inset-inline-start: 4px;
		width: 1px;
		background: var(--border);
		content: '';
	}
	.stop.past::before {
		background: color-mix(in oklch, var(--foreground) 45%, transparent);
	}
	.stop:last-child::before {
		display: none;
	}
	.dot {
		position: relative;
		width: 9px;
		height: 9px;
		flex-shrink: 0;
		margin-top: 0.875rem;
		border: 1px solid color-mix(in oklch, var(--foreground) 45%, transparent);
		border-radius: 50%;
		background: var(--background);
	}
	.past .dot {
		background: color-mix(in oklch, var(--foreground) 60%, var(--background));
	}
	.present {
		align-items: center;
	}
	.present .dot {
		margin-top: 0;
		border-color: var(--primary);
		background: var(--primary);
	}
	.now-label {
		font-size: 0.8125rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.strip {
		display: flex;
		gap: 0.5rem;
		overflow-x: auto;
		margin-inline: calc(-1 * var(--theme-page-gutter));
		padding: 0.5rem var(--theme-page-gutter) 0.25rem;
	}
	.chip {
		display: flex;
		max-width: 15rem;
		height: 2.25rem;
		align-items: center;
		gap: 0.625rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--card);
		padding-inline: 0.75rem;
		cursor: grab;
		font-size: 0.875rem;
		outline: none;
		-webkit-touch-callout: none;
		user-select: none;
	}
	.chip:hover {
		border-color: color-mix(in oklch, var(--foreground) 24%, var(--border));
	}
	.chip.moving {
		opacity: 0.35;
	}
	@media (pointer: coarse) {
		.free,
		.chip {
			height: 2.75rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.line,
		.place,
		.free {
			transition: none;
		}
	}
</style>
