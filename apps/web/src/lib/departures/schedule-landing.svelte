<!-- A scheduled post taking its place in the week, among what is already planned there. -->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { schedulingPublicationsQueryOptions } from '@openpost/query-catalog';
	import { cssColor } from '@openpost/dither/engine';
	import { Button } from '@openpost/ui/components/button';
	import type { components } from '#lib/api/types.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { weekDays } from '#lib/calendar/calendar-days.ts';
	import { calendarRequestRange } from '#lib/calendar/calendar-range.ts';
	import { formatDay } from '#lib/calendar/calendar-format.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import {
		workspaceClock,
		workspaceDateKeyFromISO,
		workspaceScheduleFromISO
	} from '#lib/components/compose/schedule-timezone.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { networkColor } from '#lib/network-colors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		publicationCalendarOccurrence,
		publicationTentativeOccurrence
	} from '#lib/publication-calendar.ts';
	import { publicationPreviewText } from '#lib/publication-preview.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { formatClockTime } from '#lib/relative-time.ts';
	import { networkList } from './departure-heading.ts';

	type Publication = components['schemas']['PublicationResponse'];

	interface Props {
		publicationID: string;
		workspaceId: string;
		scheduledAt: string;
		timeZone: string;
		weekStartsOn: number;
		/** Where it goes and how it starts, as it was just written. */
		platforms: string[];
		words: string;
		onanother: () => void | Promise<void>;
	}

	let {
		publicationID,
		workspaceId,
		scheduledAt,
		timeZone,
		weekStartsOn,
		platforms,
		words,
		onanother
	}: Props = $props();

	const day = $derived(workspaceScheduleFromISO(scheduledAt, timeZone)?.date);
	const today = $derived(workspaceClock(timeZone).date);
	const days = $derived(day ? weekDays(day, weekStartsOn, today).map(({ date }) => date) : []);
	const range = $derived(
		days.length ? calendarRequestRange(days[0], days[6], timeZone) : undefined
	);
	const week = createQuery(() => ({
		...schedulingPublicationsQueryOptions(schedulingQueryAPI, workspaceId, {
			calendarFrom: range?.from,
			calendarBefore: range?.before,
			limit: 100,
			allPages: true
		}),
		enabled: Boolean(workspaceId && days.length)
	}));

	interface Entry {
		id: string;
		at: string;
		words: string;
		platforms: string[];
		own?: boolean;
	}
	const occurrence = (publication: Publication) =>
		publicationCalendarOccurrence(publication) ?? publicationTentativeOccurrence(publication);
	const entries = $derived.by(() => {
		const byDay = new Map<string, Entry[]>();
		const place = (entry: Entry) => {
			const key = workspaceDateKeyFromISO(entry.at, timeZone);
			if (!key) return;
			const list = byDay.get(key);
			if (list) list.push(entry);
			else byDay.set(key, [entry]);
		};
		for (const publication of week.data ?? []) {
			const at = occurrence(publication);
			if (!at || publication.id === publicationID) continue;
			place({
				id: publication.id,
				at,
				words: publicationPreviewText(publication),
				platforms: (publication.renditions ?? []).map((item) => item.platform)
			});
		}
		place({ id: publicationID, at: scheduledAt, words, platforms, own: true });
		for (const list of byDay.values())
			list.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
		return byDay;
	});
	const own = $derived(day ? (entries.get(day.toString()) ?? []) : []);

	const heading = $derived.by(() => {
		if (!day) return m.calendar_status_scheduled();
		const networks = networkList(platforms);
		const time = new Date(scheduledAt).toLocaleString(getLocaleTag(), {
			weekday: 'long',
			month: 'long',
			day: 'numeric',
			year: day.year === today.year ? undefined : 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			timeZone
		});
		return networks
			? m.composer_result_scheduled({ networks, time })
			: m.post_life_scheduled({ time });
	});
	const color = (entry: Entry) => cssColor(networkColor(entry.platforms[0] ?? ''));
	const FULL = 4;
	/** The first few of a day, always with the new post among them. */
	function shownIn(list: Entry[]) {
		const place = list.findIndex((entry) => entry.own);
		const from = Math.max(0, place - FULL + 1);
		return list.slice(from, from + FULL);
	}
	const focus = (node: HTMLElement) => node.focus({ preventScroll: true });
</script>

<section class="landing" data-testid="schedule-landing">
	<h2 class="text-lg font-semibold text-balance outline-none" tabindex="-1" {@attach focus}>
		{heading}
	</h2>

	<ol class="week" aria-hidden="true">
		{#each days as date (date.toString())}
			{@const list = entries.get(date.toString()) ?? []}
			{@const shown = shownIn(list)}
			<li data-own={date.toString() === day?.toString() || undefined}>
				<span class="date">
					<span class="short">{formatDay(date, { weekday: 'short' })}</span>
					<span class="narrow">{formatDay(date, { weekday: 'narrow' })}</span>
					<strong>{formatDay(date, { day: 'numeric' })}</strong>
				</span>
				{#each shown as entry (entry.id)}
					<span class="entry" data-own={entry.own} style:--network={color(entry)}>
						<span class="time">{formatClockTime(entry.at, timeZone)}</span>
						<span class="words" dir="auto">{entry.words}</span>
					</span>
				{/each}
				{#if list.length > shown.length}
					<span class="more">+{list.length - shown.length}</span>
				{/if}
			</li>
		{/each}
	</ol>

	{#if day}
		<div class="day">
			<h3 class="text-sm font-medium">
				{formatDay(day, { weekday: 'long', day: 'numeric', month: 'long' })}
			</h3>
			<ul class="mt-1 divide-y">
				{#each own as entry (entry.id)}
					<li class="flex min-w-0 items-center gap-3 py-2.5 text-sm">
						<span
							class={[
								'w-18 shrink-0 tabular-nums',
								entry.own ? 'font-semibold' : 'text-muted-foreground'
							]}
						>
							{formatClockTime(entry.at, timeZone)}
						</span>
						<span
							class={['min-w-0 flex-1 truncate text-ui-start', entry.own && 'font-medium']}
							dir="auto"
						>
							{entry.words || m.common_untitled_post()}
						</span>
						<span class="flex max-w-1/3 flex-wrap justify-end gap-1 text-muted-foreground">
							{#each new Set(entry.platforms) as platform (platform)}
								<PlatformIcon {platform} class="size-3.5" />
							{/each}
						</span>
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	<div class="flex flex-wrap gap-2">
		<Button multiline class="max-w-full pointer-coarse:min-h-11" onclick={onanother}>
			{m.departure_next_slot()}
		</Button>
		<Button
			variant="outline"
			multiline
			class="max-w-full pointer-coarse:min-h-11"
			href={resolveAppPath(`/calendar${day ? `?date=${day.toString()}` : ''}`)}
		>
			{m.departure_see_calendar()}
		</Button>
	</div>
</section>

<style>
	.landing {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1.5rem;
		width: 100%;
		max-width: 52rem;
		margin-inline: auto;
		container-type: inline-size;
	}
	.week {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
		background: var(--card);
	}
	.week > li {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		min-width: 0;
		min-height: 5.5rem;
		padding: 0.5rem 0.375rem;
	}
	.week > li + li {
		border-inline-start: 1px solid var(--border);
	}
	.week > li[data-own] {
		background: color-mix(in oklab, var(--action-focal) 7%, transparent);
	}
	.date {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		justify-items: center;
		margin-block-end: 0.25rem;
		font-size: 0.75rem;
		color: var(--muted-foreground);
	}
	.date span {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.date strong {
		font-size: 0.9375rem;
		font-weight: 600;
		color: var(--foreground);
	}
	.narrow {
		display: none;
	}
	@container (max-width: 23rem) {
		.short {
			display: none;
		}
		.narrow {
			display: block;
		}
		.week > li {
			padding-inline: 0.125rem;
		}
	}
	.entry {
		display: block;
		height: 6px;
		margin-inline: auto;
		width: 60%;
		border-radius: 2px;
		background: var(--network);
		opacity: 0.45;
	}
	.entry[data-own] {
		opacity: 1;
		animation: land 380ms cubic-bezier(0.16, 1, 0.3, 1) 160ms backwards;
	}
	.time,
	.words {
		display: none;
	}
	.more {
		text-align: center;
		font-size: 0.6875rem;
		color: var(--muted-foreground);
	}
	@keyframes land {
		from {
			opacity: 0;
			transform: translateY(-14px);
		}
	}
	@container (min-width: 40rem) {
		.week > li {
			min-height: 9.5rem;
			padding: 0.625rem 0.5rem;
		}
		.entry {
			width: auto;
			height: auto;
			margin: 0;
			overflow: hidden;
			border-inline-start: 3px solid var(--network);
			border-radius: 0.25rem;
			background: var(--muted);
			padding: 0.1875rem 0.375rem;
			font-size: 0.75rem;
			line-height: 1.3;
			opacity: 1;
		}
		.entry[data-own] {
			background: var(--background);
			box-shadow: 0 1px 4px rgb(0 0 0 / 14%);
		}
		.time {
			display: block;
			font-variant-numeric: tabular-nums;
			color: var(--muted-foreground);
		}
		.entry[data-own] .time {
			font-weight: 600;
			color: var(--foreground);
		}
		.words {
			display: block;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
		.more {
			text-align: start;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.entry[data-own] {
			animation: none;
		}
	}
</style>
