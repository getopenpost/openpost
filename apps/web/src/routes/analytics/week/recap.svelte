<!-- One week as panels side by side. They move when someone moves them, never on their own. -->
<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import type { Week } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import WeekBest from './week-best.svelte';
	import WeekCard from './week-card.svelte';
	import WeekFact from './week-fact.svelte';
	import WeekGrowth from './week-growth.svelte';
	import WeekQuiet from './week-quiet.svelte';
	import { comparison, streakEnds, weekDays, weekPanels, type PanelId } from './week-story.ts';
	import { ownsNavigationKey } from '../metric-tabs.ts';
	import { formatCount } from '#lib/format-number.ts';

	let {
		week,
		workspaceId,
		onwrite
	}: {
		week: Week;
		workspaceId: string;
		/** Opens an empty composer. Absent for people who cannot edit. */
		onwrite?: () => void;
	} = $props();

	const reducedMotion = new MediaQuery('prefers-reduced-motion: reduce');
	const panels = $derived(weekPanels(week));
	const dayNames = $derived(weekDays(week, 'short'));
	let chosen = $state<PanelId>(untrack(() => weekPanels(week)[0] ?? 'sent'));
	const index = $derived(Math.max(0, panels.indexOf(chosen)));
	let track = $state<HTMLDivElement>();
	/** Set while a press or key is moving the track, so its passing panels do not count. */
	let settling: ReturnType<typeof setTimeout> | undefined;

	const titles = {
		quiet: m.week_quiet_title,
		sent: m.today_posts_sent,
		seen: m.analytics_views,
		best: m.today_best_post,
		growth: m.analytics_summary_followers,
		answered: m.today_answered,
		streak: m.week_card_streak,
		card: m.week_card_title
	} satisfies Record<PanelId, () => string>;

	const direction = () => (track && getComputedStyle(track).direction === 'rtl' ? -1 : 1);

	function align(behavior: ScrollBehavior) {
		track?.scrollTo({ left: index * track.clientWidth * direction(), behavior });
	}

	function show(next: number, instant = false) {
		const id = panels[Math.min(Math.max(next, 0), panels.length - 1)];
		if (!id || id === chosen) return;
		clearTimeout(settling);
		chosen = id;
		align(instant || reducedMotion.current ? 'instant' : 'smooth');
	}

	function settle() {
		clearTimeout(settling);
		settling = setTimeout(() => {
			if (!track?.clientWidth) return;
			chosen = panels[Math.round(Math.abs(track.scrollLeft) / track.clientWidth)] ?? chosen;
		}, 120);
	}

	// Another week can have other panels: the same fact stays in view when it has one.
	$effect(() => {
		void week;
		clearTimeout(settling);
		void tick().then(() => align('instant'));
	});

	$effect(() => {
		if (!track) return;
		const observer = new ResizeObserver(() => untrack(() => align('instant')));
		observer.observe(track);
		return () => {
			observer.disconnect();
			clearTimeout(settling);
		};
	});

	const ownsArrows =
		'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="tablist"], [role="slider"], [role="combobox"], [role="radiogroup"], [role="dialog"], [role="menu"], [role="listbox"], [data-dither-interactive]';

	function onkeydown(event: KeyboardEvent) {
		if (!ownsNavigationKey(event)) return;
		const target = event.target instanceof Element ? event.target : null;
		if (target && target !== document.body && !target.closest('[data-testid="week-recap"]')) return;
		if (target?.closest(ownsArrows) || document.querySelector('[role="dialog"], [role="menu"]'))
			return;
		let next: number;
		if (event.key === ' ') {
			if (target?.closest('button, a, summary, [role="switch"]')) return;
			next = index + (event.shiftKey ? -1 : 1);
		} else if (event.shiftKey) return;
		else if (event.key === 'ArrowRight') next = index + direction();
		else if (event.key === 'ArrowLeft') next = index - direction();
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = panels.length - 1;
		else return;
		event.preventDefault();
		show(next, true);
	}
</script>

<svelte:window {onkeydown} />

<div class="recap" data-testid="week-recap">
	<div
		bind:this={track}
		class="track"
		role="group"
		aria-label={m.week_panels()}
		onscroll={settle}
		data-testid="week-track"
	>
		{#each panels as id, position (id)}
			<section
				class="panel"
				aria-label={titles[id]()}
				inert={position !== index}
				data-panel={id}
				data-current={position === index || undefined}
			>
				<div class="inner">
					{#if id === 'quiet'}
						<WeekQuiet {week} {onwrite} />
					{:else if id === 'sent'}
						<WeekFact
							value={formatCount(week.sent.value)}
							label={week.sent.value === 1 ? m.week_sent_one() : m.week_sent_many()}
							note={comparison(week, week.sent)}
							daily={week.sent.daily ?? []}
							names={dayNames}
							color="var(--chart-2)"
						/>
					{:else if id === 'seen' && week.seen}
						<WeekFact
							value={formatCount(week.seen.value)}
							label={week.seen.value === 1 ? m.week_seen_one() : m.week_seen_many()}
							note={comparison(week, week.seen, { percent: true })}
							daily={week.seen.daily ?? []}
							names={dayNames}
							color="var(--chart-1)"
						/>
					{:else if id === 'best' && week.best}
						<WeekBest best={week.best} {workspaceId} timeZone={week.timezone} />
					{:else if id === 'growth'}
						<WeekGrowth {week} />
					{:else if id === 'answered' && week.answered}
						<WeekFact
							value={formatCount(week.answered.value)}
							label={week.answered.value === 1 ? m.week_answered_one() : m.week_answered_many()}
							note={comparison(week, week.answered)}
							daily={week.answered.daily ?? []}
							names={dayNames}
							color="var(--chart-3)"
						/>
					{:else if id === 'streak'}
						<WeekFact
							value={formatCount(week.streak.weeks)}
							label={m.week_streak_label()}
							note={week.streak.weeks >= week.streak.longest
								? m.week_streak_longest()
								: m.week_streak_shorter({ count: formatCount(week.streak.longest) })}
							daily={week.streak.recent ?? []}
							names={streakEnds(week)}
							chartLabel={m.today_posts_sent()}
							color="var(--chart-4)"
						/>
					{:else if id === 'card'}
						<WeekCard {week} {workspaceId} canEdit={Boolean(onwrite)} />
					{/if}
				</div>
			</section>
		{/each}
	</div>

	<nav class="steps" aria-label={m.week_panels()}>
		<Button
			variant="outline"
			size="icon"
			aria-label={m.common_previous()}
			disabled={index === 0}
			onclick={() => show(index - 1)}
		>
			<ThemeIcon role="chevron-left" class="size-4" />
		</Button>
		<ol>
			{#each panels as id, position (id)}
				<li>
					<button
						type="button"
						aria-label={titles[id]()}
						aria-current={position === index ? 'step' : undefined}
						onclick={() => show(position)}
					>
						<span></span>
					</button>
				</li>
			{/each}
		</ol>
		{#if index < panels.length - 1 && panels.at(-1) === 'card'}
			<Button variant="ghost" onclick={() => show(panels.length - 1)}>{m.preview_share()}</Button>
		{/if}
		<Button
			variant="outline"
			size="icon"
			aria-label={m.common_next()}
			disabled={index === panels.length - 1}
			onclick={() => show(index + 1)}
		>
			<ThemeIcon role="chevron-right" class="size-4" />
		</Button>
	</nav>
	<p class="sr-only" aria-live="polite">{titles[panels[index] ?? 'sent']()}</p>
</div>

<style>
	.recap {
		display: flex;
		flex: 1;
		min-height: 0;
		flex-direction: column;
	}
	/* On phones the page scrolls, so the recap takes what is left of the screen and
	   its steps stay in reach. A taller panel scrolls inside itself. */
	@media (max-width: 47.999rem) {
		.recap {
			flex: none;
			height: calc(100dvh - var(--mobile-bottom-nav-clearance, 0px) - 9.25rem);
			min-height: 26rem;
		}
	}
	/* Positioned, so hidden labels inside a panel cannot widen the page. */
	.track {
		position: relative;
		display: flex;
		flex: 1;
		min-height: 0;
		overflow: auto hidden;
		overscroll-behavior-x: contain;
		scroll-snap-type: x mandatory;
		scrollbar-width: none;
	}
	.track::-webkit-scrollbar {
		display: none;
	}
	.panel {
		display: flex;
		flex: 0 0 100%;
		min-width: 0;
		overflow: hidden auto;
		scroll-snap-align: start;
		scroll-snap-stop: always;
	}
	.inner {
		width: 100%;
		max-width: 64rem;
		margin: auto;
		padding: 1rem 0.25rem;
		container-type: inline-size;
	}
	.steps {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding-block-start: 0.75rem;
	}
	ol {
		display: flex;
		flex: 1;
		min-width: 0;
		max-width: 24rem;
		margin-inline-end: auto;
	}
	li {
		flex: 1;
		min-width: 0;
	}
	li button {
		display: flex;
		width: 100%;
		min-width: 0;
		height: 2.25rem;
		align-items: center;
		padding-inline: 2px;
		border-radius: var(--radius-sm);
		outline: none;
	}
	li span {
		width: 100%;
		height: 4px;
		border-radius: 2px;
		background: var(--border);
	}
	li button:hover span {
		background: var(--muted-foreground);
	}
	li button[aria-current] span {
		background: var(--foreground);
	}
	li button:focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	@media (pointer: coarse) {
		li button {
			height: 2.75rem;
		}
	}
</style>
