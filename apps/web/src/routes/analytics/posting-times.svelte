<!-- Which hours of the week bring more than usual, from every comparable post of the period. -->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { ditherMaskStyle, styleString } from '@openpost/dither/engine';
	import { postingSchedulesQueryOptions, schedulingQueryKeys } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { themeFill } from '@openpost/ui/components/dither';
	import * as Popover from '@openpost/ui/components/popover';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { measureColor } from '#lib/analytics-chart.ts';
	import { comparedWithUsual } from '#lib/analytics-comparison.ts';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		captureQueryMutationSession,
		settleQueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { showToast } from '#lib/toast.ts';
	import { hourSpan, nextOccurrence, usualLevel } from './posting-times.ts';

	let {
		times,
		measure,
		workspaceId,
		timezone,
		weekStart,
		canEdit,
		canPlan,
		loading,
		formatValue
	}: {
		times: components['schemas']['PostingTimes'];
		/** The result the times are ranked by. */
		measure: 'visibility' | 'engagement';
		workspaceId: string;
		timezone: string;
		weekStart: number;
		canEdit: boolean;
		/** Workspace admins own the posting times. */
		canPlan: boolean;
		loading: boolean;
		formatValue: (value: number) => string;
	} = $props();

	type Slot = { weekday: number; hour: number };
	const locale = getLocaleTag();
	const utc = (options: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
	const shortDay = utc({ weekday: 'short' });
	const longDay = utc({ weekday: 'long' });
	const hourLabel = utc({ hour: 'numeric' });
	const planned = utc({
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	});
	// 4 January 2026 is a Sunday.
	const moment = (weekday: number, hour = 0) => new Date(Date.UTC(2026, 0, 4 + weekday, hour));
	const slotName = ({ weekday, hour }: Slot) =>
		`${longDay.format(moment(weekday))}, ${hourLabel.formatRange(moment(weekday, hour), moment(weekday, hour + 1))}`;
	const countPosts = (count: number) =>
		count === 1 ? m.activity_thread_post_one({ count }) : m.calendar_day_posts_summary({ count });
	const measureName = $derived(
		(measure === 'engagement'
			? m.analytics_summary_engagement()
			: m.analytics_views()
		).toLocaleLowerCase(locale)
	);

	const found = $derived(
		new Map((times.times ?? []).map((time) => [`${time.weekday}-${time.hour}`, time]))
	);
	const at = (slot: Slot) => found.get(`${slot.weekday}-${slot.hour}`);
	const enough = $derived(found.size > 0);
	const weekdays = $derived(Array.from({ length: 7 }, (_, index) => (index + weekStart) % 7));
	const hours = $derived(enough ? hourSpan(times.times!.map(({ hour }) => hour)) : []);

	const best = $derived.by(() => {
		const [first, second] = times.days ?? [];
		if (!first || !second || first.of_usual < 1.25) return m.analytics_times_no_best();
		return m.analytics_times_best_day({
			day: longDay.format(moment(first.weekday)),
			result: comparedWithUsual(first.of_usual, { value: 1 }),
			count: first.posts
		});
	});

	// Phones turn the week on its side, so every hour stays wide enough to press.
	let width = $state(0);
	const upright = $derived(width > 0 && width < 560);
	const lines = $derived(upright ? hours.length : 7);
	const across = $derived(upright ? 7 : hours.length);
	const slotAt = (line: number, column: number): Slot =>
		upright
			? { weekday: weekdays[column]!, hour: hours[line]! }
			: { weekday: weekdays[line]!, hour: hours[column]! };
	const GAP = 3;
	const LABEL = 44;
	/** Whole pixels, so the dither cells stay sharp. The label column takes what is left over. */
	const cellWidth = $derived(
		Math.max(8, Math.floor((width + GAP - LABEL) / Math.max(1, across)) - GAP)
	);
	const labelWidth = $derived(Math.max(0, width + GAP - across * (cellWidth + GAP)));
	const every = $derived(upright ? 1 : Math.max(1, Math.ceil(46 / (cellWidth + GAP))));

	const levels = [3 / 16, 7 / 16, 11 / 16, 1];
	const flat = $derived(themeFill() === 'solid');
	const inks = $derived(
		levels.map((level) =>
			flat
				? `opacity:${0.15 + level * 0.85}`
				: level === 1
					? ''
					: styleString(ditherMaskStyle(level, { cell: 'var(--dither-cell, 2px)' }))
		)
	);

	let cursor = $state({ line: 0, column: 0 });
	let pointed = $state<{ line: number; column: number } | null>(null);
	let open = $state(false);
	let anchor = $state<HTMLElement | null>(null);
	let chosen = $state<Slot | null>(null);
	let grid = $state<HTMLDivElement>();
	const place = $derived({
		line: Math.min(cursor.line, lines - 1),
		column: Math.min(cursor.column, across - 1)
	});
	const hint = $derived(open || !pointed ? null : slotAt(pointed.line, pointed.column));

	function describe(slot: Slot) {
		const time = at(slot);
		if (!time) return m.analytics_times_none();
		return `${countPosts(time.posts)}, ${m.analytics_times_typical({
			value: formatValue(time.typical),
			measure: measureName
		})}. ${comparedWithUsual(time.of_usual, { value: 1 })}`;
	}
	function choose(
		event: MouseEvent & { currentTarget: HTMLElement },
		line: number,
		column: number
	) {
		cursor = { line, column };
		chosen = slotAt(line, column);
		anchor = event.currentTarget;
		open = true;
	}
	function onkeydown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
		const side = getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
		const moves = new Map([
			['ArrowUp', [-1, 0]],
			['ArrowDown', [1, 0]],
			['ArrowLeft', [0, -side]],
			['ArrowRight', [0, side]],
			['Home', [0, -across]],
			['End', [0, across]]
		]);
		const move = moves.get(event.key);
		if (!move) return;
		event.preventDefault();
		cursor = {
			line: Math.min(lines - 1, Math.max(0, place.line + move[0])),
			column: Math.min(across - 1, Math.max(0, place.column + move[1]))
		};
		grid?.querySelector<HTMLElement>(`[data-cell="${cursor.line}-${cursor.column}"]`)?.focus();
	}

	const schedules = createQuery(() => ({
		...postingSchedulesQueryOptions(schedulingQueryAPI, workspaceId),
		enabled: Boolean(workspaceId) && canPlan && enough
	}));
	const planning = $derived((schedules.data ?? []).filter((slot) => slot.is_active));
	const alreadyPlanned = $derived(
		chosen !== null &&
			planning.some(
				(slot) =>
					slot.local_day_of_week === chosen?.weekday &&
					slot.local_hour === chosen?.hour &&
					slot.local_minute === 0
			)
	);
	const nextDate = $derived(chosen && nextOccurrence(chosen.weekday, chosen.hour, timezone));
	const clock = $derived(chosen ? `${String(chosen.hour).padStart(2, '0')}:00` : '');
	let adding = $state(false);

	async function addPostingTime(slot: Slot) {
		if (adding) return;
		const session = captureQueryMutationSession();
		const workspace = workspaceId;
		adding = true;
		try {
			const { error, response } = await client.POST('/posting-schedules', {
				body: {
					workspace_id: workspace,
					local_day_of_week: slot.weekday,
					local_hour: slot.hour,
					local_minute: 0,
					day_of_week: slot.weekday,
					utc_hour: slot.hour,
					utc_minute: 0
				}
			});
			if (!settleQueryMutationSession(session, response)) return;
			if (error) throw error;
			await reconcileQueryMutation(queryClient, session, {
				invalidate: [
					{ queryKey: schedulingQueryKeys.postingSchedules(workspace) },
					{ queryKey: schedulingQueryKeys.freePostingTimesRoot(workspace) }
				]
			});
			if (workspace === workspaceId) showToast(m.settings_time_added(), 'success');
		} catch (cause) {
			if (workspace === workspaceId)
				showToast(toUserMessage(cause, m.settings_action_failed()), 'error');
		} finally {
			adding = false;
		}
	}
</script>

{#snippet ink(level: number)}
	<span class="ink" style={inks[level]} aria-hidden="true"></span>
{/snippet}

<section
	class="panel"
	aria-labelledby="analytics-times-heading"
	style:--measure={measureColor[measure]}
	data-testid="analytics-posting-times"
>
	<div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
		<SectionHeading id="analytics-times-heading">{m.analytics_times_title()}</SectionHeading>
		{#if enough}<p class="text-sm text-muted-foreground">{best}</p>{/if}
	</div>

	{#if !enough}
		<p class="mt-2 text-sm text-muted-foreground">
			{m.analytics_times_too_few({ required: times.required, count: times.posts })}
		</p>
	{:else}
		<div
			class={['times mt-4', loading && 'opacity-60']}
			bind:clientWidth={width}
			style:--cell="{cellWidth}px"
			style:--label="{labelWidth}px"
			style:--across={across}
			style:--lines={lines}
		>
			{#if width > 0}
				<div class="row head" aria-hidden="true">
					<span></span>
					{#each { length: across } as _, column (column)}
						<span class={['tick', upright && 'text-center']}
							>{#if column % every === 0}{upright
									? shortDay.format(moment(weekdays[column]!))
									: hourLabel.format(moment(0, hours[column]!))}{/if}</span
						>
					{/each}
				</div>
				<div
					bind:this={grid}
					role="grid"
					tabindex="-1"
					aria-labelledby="analytics-times-heading"
					class="rows"
					{onkeydown}
					onpointerleave={() => (pointed = null)}
				>
					{#each { length: lines } as _, line (line)}
						<div class="row" role="row">
							<span class="tick" role="rowheader"
								>{upright
									? hourLabel.format(moment(0, hours[line]!))
									: shortDay.format(moment(weekdays[line]!))}</span
							>
							{#each { length: across } as _, column (column)}
								{@const slot = slotAt(line, column)}
								{@const time = at(slot)}
								<div role="gridcell">
									<button
										type="button"
										class="cell"
										data-cell="{line}-{column}"
										tabindex={place.line === line && place.column === column ? 0 : -1}
										aria-label="{slotName(slot)}: {describe(slot)}"
										aria-haspopup="dialog"
										onclick={(event) => choose(event, line, column)}
										onpointerenter={(event) => {
											if (event.pointerType === 'mouse') pointed = { line, column };
										}}
										onfocus={(event) => {
											cursor = { line, column };
											if (event.currentTarget.matches(':focus-visible')) pointed = { line, column };
										}}
										onblur={() => (pointed = null)}
										>{#if time}{@render ink(usualLevel(time.of_usual))}{/if}</button
									>
								</div>
							{/each}
						</div>
					{/each}
					{#if hint && pointed}
						{@const time = at(hint)}
						<div
							class="hint"
							aria-hidden="true"
							style:--line={pointed.line}
							style:inset-inline-start="clamp(0px, calc({labelWidth +
								pointed.column * (cellWidth + GAP) +
								cellWidth / 2}px - 7rem), calc(100% - 14rem))"
						>
							<span class="text-muted-foreground">{slotName(hint)}</span>
							{#if time}
								<span class="font-medium"
									>{countPosts(time.posts)}, {m.analytics_times_typical({
										value: formatValue(time.typical),
										measure: measureName
									})}</span
								>
								<span>{comparedWithUsual(time.of_usual, { value: 1 })}</span>
							{:else}
								<span>{m.analytics_times_none()}</span>
							{/if}
						</div>
					{/if}
				</div>
			{/if}
		</div>
		<div
			class="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs text-muted-foreground"
		>
			<p>{m.analytics_times_basis()}</p>
			<p class="flex items-center gap-1.5">
				{m.analytics_times_below()}
				{#each levels as _, level (level)}<span class="key">{@render ink(level)}</span>{/each}
				{m.analytics_times_double()}
			</p>
		</div>
	{/if}
</section>

<Popover.Root bind:open>
	<Popover.Content
		customAnchor={anchor}
		class="w-72 space-y-3"
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			anchor?.focus({ preventScroll: true });
		}}
	>
		{#if chosen && nextDate}
			<div class="space-y-1">
				<h3 class="text-sm font-semibold">{slotName(chosen)}</h3>
				<p class="text-sm text-muted-foreground">{describe(chosen)}</p>
			</div>
			{#if canEdit}
				<div class="space-y-1.5">
					<Button
						href={resolveAppPath(`/?date=${nextDate}&time=${clock}`)}
						class="w-full"
						aria-describedby="analytics-times-next">{m.analytics_times_post()}</Button
					>
					<p id="analytics-times-next" class="text-center text-xs text-muted-foreground">
						{planned.format(
							new Date(Date.UTC(nextDate.year, nextDate.month - 1, nextDate.day, chosen.hour))
						)}
					</p>
				</div>
			{/if}
			{#if alreadyPlanned}
				<p class="flex items-center justify-center gap-1.5 text-sm text-muted-foreground">
					<ThemeIcon role="check" class="size-4" />{m.analytics_times_added()}
				</p>
			{:else if canPlan && planning.length > 0}
				<Button
					variant="ghost"
					class="w-full"
					aria-busy={adding}
					disabled={adding}
					onclick={() => chosen && addPostingTime(chosen)}>{m.analytics_times_add()}</Button
				>
			{/if}
		{/if}
	</Popover.Content>
</Popover.Root>

<style>
	.row {
		display: grid;
		grid-template-columns: var(--label) repeat(var(--across), calc(var(--cell) + var(--gap)));
		align-items: center;
	}
	.row > :not(:first-child) {
		width: var(--cell);
	}
	.times {
		--gap: 3px;
	}
	/* The last column's gap hangs past the edge, so its cells end where the page does. */
	.rows,
	.head {
		margin-inline-end: calc(var(--gap) * -1);
	}
	.rows {
		position: relative;
		display: grid;
		gap: var(--gap);
		outline: none;
	}
	.head {
		margin-block-end: 0.375rem;
	}
	.tick {
		overflow: visible;
		color: var(--muted-foreground);
		font-size: 0.6875rem;
		line-height: 1rem;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.cell {
		display: block;
		width: 100%;
		/* The week has seven columns at every width, so a cell is narrower than the touch minimum. */
		min-width: 0;
		height: 1.75rem;
		overflow: hidden;
		border-radius: 3px;
		background: color-mix(in oklch, var(--foreground) 5%, transparent);
	}
	.ink {
		display: block;
		width: 100%;
		height: 100%;
		background: var(--measure);
	}
	.cell:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 1px;
	}
	@media (hover: hover) {
		.cell:hover {
			outline: 1.5px solid var(--foreground);
			outline-offset: 1px;
		}
	}
	@media (pointer: coarse) {
		.cell {
			height: 2.75rem;
		}
	}
	.key {
		width: 1rem;
		height: 1rem;
		overflow: hidden;
		border-radius: 3px;
		background: color-mix(in oklch, var(--foreground) 5%, transparent);
	}
	.hint {
		position: absolute;
		/* Rows share one height, so the line's own share of the grid is its place. */
		bottom: calc(100% - (100% + var(--gap)) / var(--lines) * var(--line) + 0.375rem);
		z-index: 10;
		display: flex;
		width: max-content;
		max-width: 14rem;
		flex-direction: column;
		border: 1px solid var(--border);
		border-radius: 0.5rem;
		background: var(--popover);
		padding: 0.5rem 0.625rem;
		color: var(--popover-foreground);
		font-size: 0.75rem;
		line-height: 1.125rem;
		box-shadow: 0 8px 24px -12px rgb(0 0 0 / 0.6);
		pointer-events: none;
	}
</style>
