<script lang="ts">
	import { ArrowRight, ChevronDown, ExternalLink, Play, Rss } from '@lucide/svelte';
	import { ditherMask } from '@openpost/dither/engine';
	import { Button } from '@openpost/ui/components/button';
	import PageHero from '../_components/PageHero.svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { githubUrl } from '../_marketing';
	import ChangeClip from './ChangeClip.svelte';
	import DemoGallery from './DemoGallery.svelte';
	import { plainText, releaseDemo } from '@openpost/changelog/release-items';
	import PaceChart from './PaceChart.svelte';
	import type { Group, Inline } from '@openpost/changelog/release-items';
	import type { PageData } from './$types';

	type Release = PageData['sections'][number];
	let { data }: { data: PageData } = $props();
	let player = $state<{ release: Release; index: number; trigger: HTMLElement }>();

	function openDemo(event: MouseEvent, release: Release, index: number) {
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || index < 0) return;
		const trigger = event.currentTarget;
		if (!(trigger instanceof HTMLElement)) return;
		event.preventDefault();
		player = { release, index, trigger };
	}

	const changelogUrl = `${githubUrl}/blob/main/CHANGELOG.md`;
	const numberFormat = new Intl.NumberFormat('en');
	const kindClass = (kind: string) =>
		['New', 'Improved', 'Fixed', 'Security'].includes(kind) ? kind.toLowerCase() : 'other';
	const heading = (label: string) => (label === 'Unreleased' ? 'Unreleased' : `v${label}`);
	const monthId = (month: string) => month.toLowerCase().replace(/\s+/g, '-');
	const months = $derived(
		[...new Set(data.sections.flatMap((entry) => (entry.month ? [entry.month] : [])))].map(
			(label) => ({ label, id: monthId(label) })
		)
	);
	const linkedRelease = $derived(typeof window === 'undefined' ? '' : page.url.hash);
	/* Open the newest release, and every release up to the first one with notes for customers. */
	const firstUserIndex = $derived(
		Math.max(
			0,
			data.sections.findIndex((entry) => entry.userTotal > 0)
		)
	);
	/** "3 new, 5 fixed, 2 for developers": counted from the grouped notes. */
	function counts(entry: Release) {
		const groups = entry.lead;
		const demos = entry.demos.length;
		const parts = groups.reduce<Record<string, number>>((total, group) => {
			const kind = group.kind.toLowerCase();
			total[kind] = (total[kind] ?? 0) + group.items.length;
			return total;
		}, {});
		const text = Object.entries(parts).map(([kind, count]) => `${count} ${kind}`);
		if (entry.operatorTotal > 0) text.push(`${entry.operatorTotal} for developers`);
		if (demos) text.push(demos === 1 ? '1 demo' : `${demos} demos`);
		return text.map((count) => count.replace(' ', '\u00a0')).join(', ');
	}
</script>

<div class="marketing-shell">
	<PageHero align="start">
		{#snippet title()}What’s new<br /><HeroAccent>in OpenPost.</HeroAccent>{/snippet}
		{#snippet lead()}
			New tools, small improvements, and fixes that make your day easier.
		{/snippet}
		{#snippet actions()}
			<Button href={changelogUrl} size="lg">
				Full changelog
				<ExternalLink data-icon="inline-end" />
			</Button>
			<Button href={`${githubUrl}/releases`} variant="outline" size="lg">All releases</Button>
			<a class="feed-link focus-ring" href={resolve('/changelog.xml')} type="application/atom+xml">
				<Rss aria-hidden="true" />
				Subscribe by RSS
			</a>
		{/snippet}
		{#snippet aside()}
			<section class="pace" aria-labelledby="pace-title">
				<h2 id="pace-title" class="sr-only">Release pace</h2>
				<dl class="pace-stats">
					<div>
						<dt>Releases in 90 days</dt>
						<dd>{numberFormat.format(data.pace.releases90)}</dd>
					</div>
					<div>
						<dt>Changes shipped</dt>
						<dd>{numberFormat.format(data.pace.changes90)}</dd>
					</div>
				</dl>
				<PaceChart weeks={data.pace.weeks} />
				<p class="pace-note">
					Counted from the release notes, up to v{data.pace.latestLabel} on {data.pace.latestDate}.
				</p>
			</section>
		{/snippet}
	</PageHero>
</div>

<section class="releases" aria-labelledby="releases-title">
	<div class="marketing-shell">
		{#if data.highlights.length > 0}
			<section
				style:--grain={ditherMask(0.5, { cell: 2 })}
				class="highlights"
				aria-labelledby="highlights-title"
			>
				<div class="section-head">
					<h2 id="highlights-title" class="section-heading">Recently shipped</h2>
					<p class="section-lead">The newest things you can use, in plain words.</p>
				</div>
				<ul>
					{#each data.highlights as highlight, index (index)}
						<li use:reveal={{ delay: index * STAGGER_MS, kind: 'rise' }}>
							<a class="highlight tone-{index % 3} focus-ring" href={`#v${highlight.label}`}>
								<span class="highlight-meta">
									<span class="highlight-version">v{highlight.label}</span>
									{#if highlight.displayDate}<span>{highlight.displayDate}</span>{/if}
								</span>
								<span class="highlight-text">{@render inline(highlight.text, false)}</span>
								<span class="highlight-more"
									>Read the release <ArrowRight aria-hidden="true" /></span
								>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
		<div class="timeline-head">
			<h2 id="releases-title" class="section-heading">Every release</h2>
			<a class="feed-link focus-ring" href={resolve('/changelog.xml')} type="application/atom+xml">
				<Rss aria-hidden="true" />
				RSS feed
			</a>
		</div>
		<div class="timeline">
			<nav class="jump" aria-label="Jump to a month">
				<ul>
					{#each months as month (month.id)}
						<li>
							<a class="focus-ring" href={`#${month.id}`}>{month.label}</a>
						</li>
					{/each}
				</ul>
			</nav>
			<div class="release-list">
				{#each data.sections as entry, index (entry.label)}
					{@const previous = data.sections[index - 1]}
					{#if entry.month && entry.month !== previous?.month}
						<h3 class="month-marker" id={monthId(entry.month)}>
							{entry.month}
						</h3>
					{/if}
					<article
						id={entry.label === 'Unreleased' ? 'unreleased' : `v${entry.label}`}
						class="release scroll-mt-24"
						aria-labelledby={`release-${entry.label}`}
					>
						<details open={index <= firstUserIndex || linkedRelease === `#v${entry.label}`}>
							<summary class="focus-ring">
								<span class="release-title">
									<h4 id={`release-${entry.label}`}>{heading(entry.label)}</h4>
									{#if entry.date}
										<time datetime={entry.date}>{entry.displayDate ?? entry.date}</time>
									{:else}
										<span class="rail-meta">In progress</span>
									{/if}
								</span>
								<span class="counts">{counts(entry)}</span>
								<ChevronDown class="chevron" aria-hidden="true" />
							</summary>
							<div class="release-body">
								{#if entry.intro.length > 0}
									<p class="release-intro">{entry.intro.join(' ')}</p>
								{/if}
								{#if entry.userTotal === 0}
									<p class="operator-only">This release only changes setup and developer tools.</p>
								{/if}
								{#if entry.demos.length}
									<DemoGallery
										demos={entry.demos}
										label={heading(entry.label)}
										onplay={(event, i) => openDemo(event, entry, i)}
									/>
								{/if}
								{@render groups(entry.lead, entry, 'user')}
								{#if entry.operatorTotal > 0}
									<details class="operator">
										<summary class="operator-title focus-ring">
											<span>For self-hosters and developers</span>
											<span class="operator-count"
												>{entry.operatorTotal}
												{entry.operatorTotal === 1 ? 'note' : 'notes'}</span
											>
											<ChevronDown class="chevron" aria-hidden="true" />
										</summary>
										<div class="operator-body">
											{@render groups(entry.operator, entry, 'operator')}
										</div>
									</details>
								{/if}
							</div>
						</details>
					</article>
				{/each}
				<div class="releases-end">
					<a class="focus-ring" href={changelogUrl} target="_blank" rel="noreferrer">
						Earlier releases on GitHub <ArrowRight aria-hidden="true" />
					</a>
				</div>
			</div>
		</div>
	</div>
</section>

{#if player}
	<ChangeClip
		demos={player.release.demos}
		start={player.index}
		onclose={() => {
			player?.trigger.focus({ preventScroll: true });
			player = undefined;
		}}
	/>
{/if}

{#snippet inline(tokens: Inline[], links = true)}
	{#each tokens as token, index (index)}
		{#if token.type === 'code'}<code>{token.text}</code>{:else if token.type === 'strong'}<strong
				>{token.text}</strong
			>{:else if token.type === 'link' && links}<a
				class="focus-ring"
				href={token.href}
				rel="noreferrer">{token.text}</a
			>{:else}{token.text}{/if}
	{/each}
{/snippet}

{#snippet groups(list: Group[], entry: Release, part: string)}
	{@const label = entry.label}
	{#each list as group, groupIndex (groupIndex)}
		<section class="change-group" aria-labelledby={`${label}-${part}-${groupIndex}`}>
			<p id={`${label}-${part}-${groupIndex}`} class="kind kind-{kindClass(group.kind)}">
				{group.kind}
			</p>
			<ul>
				{#each group.items as item, itemIndex (itemIndex)}
					{@const clip = releaseDemo(item)}
					<li class:with-demo={clip}>
						{@render inline(clip ? item.slice(0, -1) : item)}
						{#if clip}
							{@const src = new URL(clip).pathname}
							{@const i = entry.demos.findIndex((d) => d.src === src)}
							<a
								class="demo-link focus-ring"
								href={src}
								aria-label={'Play demo: ' + (entry.demos[i]?.title ?? plainText(item.slice(0, -1)))}
								aria-haspopup="dialog"
								onclick={(event) => openDemo(event, entry, i)}
								><Play size={14} fill="currentColor" aria-hidden="true" /></a
							>
						{/if}
					</li>
				{/each}
			</ul>
		</section>
	{/each}
{/snippet}

<style>
	.feed-link {
		display: inline-flex;
		min-height: 2.75rem;
		align-items: center;
		gap: 0.45rem;
		border-radius: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.875rem;
		font-weight: 600;
	}
	.feed-link :global(svg) {
		width: 1rem;
		height: 1rem;
		color: var(--primary);
	}
	.feed-link:hover {
		color: var(--foreground);
	}

	.pace {
		container-type: inline-size;
		overflow-wrap: anywhere;
		padding: min(1.25rem, 6vw);
		border: 1px solid var(--border);
		border-radius: 1rem;
		background: var(--card);
	}
	.pace-stats {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 1rem;
		margin-bottom: 1.25rem;
	}
	@container (width < 10rem) {
		.pace-stats {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	.pace-stats dt {
		color: var(--muted-foreground);
		font-size: 0.75rem;
		font-weight: 600;
	}
	.pace-stats dd {
		margin-top: 0.25rem;
		font-size: clamp(1.75rem, 3vw, 2.25rem);
		font-weight: 640;
		font-variant-numeric: tabular-nums;
		letter-spacing: -0.03em;
		line-height: 1;
	}
	.pace-note {
		margin-top: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.75rem;
		line-height: 1.5;
	}

	.releases {
		padding-block: clamp(3rem, 6vw, 5rem);
		border-top: 1px solid var(--border);
	}

	/* Recently shipped: three large cards in the brand panels. */
	.highlights {
		margin-bottom: clamp(4rem, 8vw, 6rem);
	}
	.highlights ul {
		display: grid;
		gap: 1rem;
	}
	.highlight {
		container-type: inline-size;
		display: grid;
		height: 100%;
		grid-template-rows: auto 1fr auto;
		gap: 1.25rem;
		padding: clamp(1.5rem, 2.5vw, 2rem);
		border-radius: 1.25rem;
		transition: transform var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.tone-0 {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.tone-1 {
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.tone-2 {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.highlight-meta {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 0.75rem;
		font-size: 0.875rem;
		font-weight: 550;
	}
	.highlight-version {
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.highlight-text {
		font-size: clamp(1.125rem, 1.6vw, 1.3rem);
		font-weight: 550;
		line-height: 1.4;
		letter-spacing: -0.01em;
		overflow-wrap: anywhere;
	}
	.highlight-text :global(strong) {
		font-weight: 700;
	}
	.highlight-more {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.9375rem;
		font-weight: 600;
		text-decoration: underline;
		text-underline-offset: 5px;
	}
	.highlight-more::after {
		content: '';
		margin-inline-start: auto;
		width: 5rem;
		height: 2.5rem;
		flex: none;
		mask-image: var(--grain);
	}
	.tone-0 .highlight-more::after {
		background: repeating-radial-gradient(
			circle at 50% 100%,
			currentColor 0 4px,
			transparent 4px 9px
		);
		border-radius: 100% 100% 0 0 / 200% 200% 0 0;
	}
	.tone-1 .highlight-more::after {
		background: repeating-conic-gradient(
			from -90deg at 50% 100%,
			currentColor 0 10deg,
			transparent 10deg 20deg
		);
		border-radius: 100% 100% 0 0 / 200% 200% 0 0;
	}
	.tone-2 .highlight-more::after {
		background: repeating-linear-gradient(-60deg, currentColor 0 6px, transparent 6px 11px);
		clip-path: polygon(0 100%, 37% 16%, 51% 47%, 72% 0, 100% 100%);
	}
	@container (width < 15rem) {
		.highlight-more::after {
			display: none;
		}
	}
	.highlight-more :global(svg) {
		width: 1rem;
		height: 1rem;
	}
	.highlight:active {
		transform: scale(0.97);
	}
	@media (hover: hover) and (pointer: fine) {
		.highlight:hover {
			transform: translateY(-2px);
		}
	}
	@media (min-width: 48rem) {
		.highlights ul {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 1.5rem;
		}
	}

	/* The full record */
	.timeline-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.5rem 2rem;
		margin-bottom: 2rem;
	}
	.timeline {
		display: grid;
		gap: 2rem;
	}
	.jump {
		display: none;
	}
	@media (min-width: 64rem) {
		.timeline {
			grid-template-columns: 11rem minmax(0, 1fr);
			gap: 4rem;
		}
		.jump {
			display: block;
			position: sticky;
			top: 6rem;
			align-self: start;
		}
		.jump ul {
			display: grid;
			gap: 0.125rem;
			border-left: 1px solid var(--border);
		}
		.jump a {
			display: block;
			padding: 0.4rem 0 0.4rem 1rem;
			margin-left: -1px;
			border-left: 1px solid transparent;
			color: var(--muted-foreground);
			font-size: 0.9375rem;
		}
		.jump a:hover {
			color: var(--foreground);
			border-left-color: var(--foreground);
		}
	}
	.release-list {
		min-width: 0;
		max-width: 52rem;
	}
	.month-marker {
		scroll-margin-top: 6rem;
		padding-block: 2rem 0.75rem;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		font-weight: 650;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.month-marker:first-child {
		padding-top: 0;
	}
	.release {
		border-top: 1px solid var(--border);
	}
	.month-marker + .release ~ .release:last-of-type,
	.release:last-of-type {
		border-bottom: 1px solid var(--border);
	}
	.release > details > summary {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.25rem 1rem;
		min-height: 4rem;
		padding-block: 1rem;
		cursor: pointer;
		list-style: none;
		border-radius: 0.5rem;
	}
	.release > details > summary::-webkit-details-marker {
		display: none;
	}
	.release-title {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.25rem 1rem;
	}
	.release-title h4 {
		font-size: 1.25rem;
		font-weight: 650;
		letter-spacing: -0.02em;
		font-variant-numeric: tabular-nums;
	}
	.release-title time,
	.rail-meta {
		color: var(--muted-foreground);
		font-size: 0.9375rem;
	}
	.counts {
		grid-column: 1;
		color: var(--muted-foreground);
		font-size: 0.875rem;
	}
	.release > details > summary :global(.chevron) {
		grid-column: 2;
		grid-row: 1 / span 2;
		width: 1.25rem;
		height: 1.25rem;
		color: var(--muted-foreground);
		transition: transform var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.release > details[open] > summary :global(.chevron) {
		transform: rotate(180deg);
	}
	@media (min-width: 40rem) {
		.counts {
			grid-column: auto;
		}
		.release > details > summary :global(.chevron) {
			grid-column: auto;
			grid-row: auto;
		}
		.release > details > summary {
			grid-template-columns: minmax(0, 1fr) auto auto;
		}
	}
	.release-body {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1.5rem;
		padding-bottom: 2rem;
		overflow-wrap: anywhere;
	}
	.release-intro {
		font-size: 1rem;
		line-height: 1.7;
		color: var(--muted-foreground);
	}
	.change-group {
		display: grid;
		gap: 0.75rem;
	}
	.kind {
		justify-self: start;
		padding: 0.2rem 0.6rem;
		border-radius: 999px;
		font-size: 0.75rem;
		font-weight: 650;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		background: var(--muted);
		color: var(--foreground);
	}
	.kind-new {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.kind-improved {
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.kind-fixed {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.change-group ul {
		display: grid;
		gap: 0.75rem;
	}
	.change-group li {
		position: relative;
		padding-inline-start: 1.1rem;
		font-size: 1rem;
		line-height: 1.65;
	}
	.change-group li::before {
		content: '';
		position: absolute;
		top: 0.75em;
		inset-inline-start: 0;
		width: 0.4rem;
		height: 1px;
		background: var(--muted-foreground);
	}
	.change-group li :global(code) {
		padding: 0.05rem 0.3rem;
		border-radius: 0.3rem;
		background: var(--muted);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.85em;
		overflow-wrap: anywhere;
		word-break: break-word;
	}
	.change-group li :global(strong) {
		font-weight: 620;
	}
	.change-group li :global(a) {
		color: var(--primary);
		text-decoration: underline;
		text-underline-offset: 0.15em;
	}
	.change-group ul:has(.demo-link) li {
		padding-inline-start: 2.25rem;
	}
	.change-group ul:has(.demo-link) li::before {
		inset-inline-start: 0.65rem;
	}
	.change-group li.with-demo::before {
		display: none;
	}
	.demo-link {
		position: absolute;
		inset-block-start: 0;
		inset-inline-start: 0;
		display: grid;
		place-items: center;
		inline-size: 1.65rem;
		block-size: 1.65rem;
		border-radius: 50%;
		background: var(--muted);
	}
	.demo-link:hover {
		background: var(--accent);
	}
	@media (pointer: coarse) {
		.change-group ul:has(.demo-link) li {
			padding-inline-start: max(48px, 2.25rem);
			min-height: 36px;
		}
		.demo-link {
			min-width: 44px;
			min-height: 44px;
			inset-block-start: min(0px, calc(0.825rem - 22px));
			inset-inline-start: min(0px, calc(0.825rem - 22px));
			background: transparent;
		}
	}
	.operator-only {
		color: var(--muted-foreground);
	}
	/* Notes for people who run or build on OpenPost come after the customer notes. */
	.operator {
		border-radius: 0.9rem;
		background: var(--marketing-section);
	}
	.operator-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.75rem;
		min-height: 2.75rem;
		padding: 0.75rem 1.25rem;
		border-radius: 0.9rem;
		cursor: pointer;
		list-style: none;
		font-size: 0.9375rem;
		font-weight: 650;
	}
	.operator-title::-webkit-details-marker {
		display: none;
	}
	.operator-count {
		color: var(--muted-foreground);
		font-size: 0.875rem;
		font-weight: 500;
	}
	.operator-title :global(.chevron) {
		width: 1rem;
		height: 1rem;
		margin-left: auto;
		color: var(--muted-foreground);
		transition: transform var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.operator[open] .operator-title :global(.chevron) {
		transform: rotate(180deg);
	}
	.operator-body {
		display: grid;
		gap: 1.25rem;
		padding: 0 1.25rem 1.25rem;
	}
	.operator .change-group li {
		color: var(--muted-foreground);
		font-size: 0.9375rem;
	}

	.releases-end a {
		display: inline-flex;
		min-height: 2.75rem;
		align-items: center;
		gap: 0.4rem;
		margin-top: 2rem;
		border-radius: 0.5rem;
		color: var(--primary);
		font-size: 0.9375rem;
		font-weight: 650;
	}
	.releases-end a :global(svg) {
		width: 1rem;
		height: 1rem;
	}

	@media (prefers-reduced-motion: reduce) {
		.highlight,
		.release > details > summary :global(.chevron),
		.operator-title :global(.chevron) {
			transition: none;
		}
		.highlight:hover,
		.highlight:active {
			transform: none;
		}
	}
</style>
