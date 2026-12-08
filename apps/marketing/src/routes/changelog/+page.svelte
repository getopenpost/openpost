<script lang="ts">
	import { ArrowRight, ExternalLink, Rss } from '@lucide/svelte';
	import { Button } from '@openpost/ui/components/button';
	import PageHero from '../_components/PageHero.svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';
	import { resolve } from '$app/paths';
	import { githubUrl } from '../_marketing';
	import PaceChart from './PaceChart.svelte';
	import type { Group, Inline, ReleaseView } from './release-items';

	type ChangelogPageData = {
		sections: Array<
			ReleaseView & {
				label: string;
				date?: string;
				displayDate?: string;
				month?: string;
				intro: string[];
				total: number;
			}
		>;
		highlights: Array<{ label: string; displayDate?: string; text: Inline[] }>;
		pace: {
			latestLabel: string;
			latestDate: string;
			releases90: number;
			changes90: number;
			weeks: Array<{ week: string; releases: number; changes: number }>;
		};
	};

	let { data }: { data: ChangelogPageData } = $props();

	const changelogUrl = `${githubUrl}/blob/main/CHANGELOG.md`;
	const numberFormat = new Intl.NumberFormat('en');
	const kindClass = (kind: string) =>
		['New', 'Improved', 'Fixed', 'Security'].includes(kind) ? kind.toLowerCase() : 'other';
	const heading = (label: string) => (label === 'Unreleased' ? 'Unreleased' : `v${label}`);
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
				Subscribe to the feed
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
			<section class="highlights" aria-labelledby="highlights-title" use:reveal>
				<h2 id="highlights-title">Recently added</h2>
				<ul>
					{#each data.highlights as highlight, index (index)}
						<li>
							<a class="highlight focus-ring" href={`#v${highlight.label}`}>
								<span class="highlight-meta">
									v{highlight.label}{#if highlight.displayDate}&nbsp;· {highlight.displayDate}{/if}
								</span>
								<span class="highlight-text">{@render inline(highlight.text, false)}</span>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
		<h2 id="releases-title" class="sr-only">Latest releases</h2>
		{#each data.sections as entry, index (entry.label)}
			{@const previous = data.sections[index - 1]}
			{#if entry.month && entry.month !== previous?.month}
				<p class="month-marker">{entry.month}</p>
			{/if}
			<article
				id={entry.label === 'Unreleased' ? 'unreleased' : `v${entry.label}`}
				class="release scroll-mt-24"
				aria-labelledby={`release-${entry.label}`}
				use:reveal={{ delay: Math.min(index, 3) * STAGGER_MS }}
			>
				<div class="release-rail">
					<h2 id={`release-${entry.label}`}>{heading(entry.label)}</h2>
					{#if entry.date}
						<time datetime={entry.date}>{entry.displayDate ?? entry.date}</time>
					{:else}
						<span class="rail-meta">In progress</span>
					{/if}
					<span class="rail-meta">{entry.total} {entry.total === 1 ? 'change' : 'changes'}</span>
				</div>
				<div class="release-body">
					{#if entry.intro.length > 0}
						<p class="release-intro">{entry.intro.join(' ')}</p>
					{/if}
					{#if entry.userTotal === 0}
						<p class="operator-only">This release only changes setup and developer tools.</p>
					{/if}
					{@render groups(entry.lead, entry.label, 'lead')}
					{#if entry.more.length > 0}
						<details class="release-more">
							<summary class="focus-ring">Show all {entry.userTotal} changes</summary>
							{@render groups(entry.more, entry.label, 'more')}
						</details>
					{/if}
					{#if entry.operatorTotal > 0}
						<details class="release-more release-operator">
							<summary class="focus-ring">
								For self-hosters and developers ({entry.operatorTotal})
							</summary>
							{@render groups(entry.operator, entry.label, 'operator')}
						</details>
					{/if}
				</div>
			</article>
		{/each}
		<div class="releases-end">
			<a class="focus-ring" href={changelogUrl} target="_blank" rel="noreferrer">
				Earlier releases on GitHub <ArrowRight aria-hidden="true" />
			</a>
		</div>
	</div>
</section>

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

{#snippet groups(list: Group[], label: string, part: string)}
	{#each list as group, groupIndex (groupIndex)}
		<section class="change-group" aria-labelledby={`${label}-${part}-${groupIndex}`}>
			<h3 id={`${label}-${part}-${groupIndex}`} class="kind kind-{kindClass(group.kind)}">
				{group.kind}
			</h3>
			<ul>
				{#each group.items as item, itemIndex (itemIndex)}
					<li>{@render inline(item)}</li>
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
		padding: 1.25rem;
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
		padding-block: 1rem clamp(4rem, 8vw, 6rem);
		border-top: 1px solid var(--border);
	}
	.month-marker {
		margin-top: 2.5rem;
		color: var(--muted-foreground);
		font-size: 0.75rem;
		font-weight: 650;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}
	.release {
		display: grid;
		gap: 1rem;
		padding-block: 2rem;
		border-bottom: 1px solid var(--border);
	}
	.month-marker + .release {
		margin-top: 0.75rem;
		border-top: 1px solid var(--border);
	}
	.release-rail {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.25rem 0.9rem;
	}
	.release-rail h2 {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 1.25rem;
		font-weight: 650;
		letter-spacing: -0.02em;
	}
	.release-rail time {
		color: var(--foreground);
		font-size: 0.875rem;
		font-weight: 550;
	}
	.rail-meta {
		color: var(--muted-foreground);
		font-size: 0.8rem;
	}
	.release-body {
		display: grid;
		min-width: 0;
		max-width: 68ch;
		gap: 1.25rem;
		overflow-wrap: anywhere;
	}
	.release-intro {
		color: var(--muted-foreground);
		line-height: 1.7;
	}
	.change-group {
		display: grid;
		gap: 0.6rem;
	}
	.kind {
		justify-self: start;
		padding: 0.15rem 0.55rem;
		border-radius: 999px;
		font-size: 0.7rem;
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
		gap: 0.6rem;
	}
	.change-group li {
		position: relative;
		padding-left: 1rem;
		color: var(--muted-foreground);
		font-size: 0.9375rem;
		line-height: 1.65;
	}
	.change-group li::before {
		content: '';
		position: absolute;
		top: 0.7em;
		left: 0;
		width: 0.35rem;
		height: 1px;
		background: var(--muted-foreground);
	}
	.release-more summary {
		display: inline-flex;
		min-height: 2.75rem;
		align-items: center;
		cursor: pointer;
		border-radius: 0.5rem;
		color: var(--primary);
		font-size: 0.875rem;
		font-weight: 650;
	}
	.release-more[open] summary {
		margin-bottom: 1rem;
	}
	.release-more > :global(.change-group + .change-group) {
		margin-top: 1.25rem;
	}
	.change-group li :global(code) {
		padding: 0.05rem 0.3rem;
		border-radius: 0.3rem;
		background: var(--muted);
		color: var(--foreground);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.85em;
	}
	.change-group li :global(strong) {
		color: var(--foreground);
		font-weight: 620;
	}
	.change-group li :global(a) {
		color: var(--primary);
		text-decoration: underline;
		text-underline-offset: 0.15em;
	}
	.operator-only {
		color: var(--muted-foreground);
		font-size: 0.9375rem;
	}
	.release-more + .release-operator {
		margin-top: -1rem;
	}
	.release-operator summary {
		color: var(--muted-foreground);
	}
	.release-operator summary:hover {
		color: var(--foreground);
	}

	.highlights {
		padding-block: 2rem 1rem;
	}
	.highlights h2 {
		color: var(--muted-foreground);
		font-size: 0.75rem;
		font-weight: 650;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}
	.highlights ul {
		display: grid;
		gap: 0.75rem;
		margin-top: 0.9rem;
	}
	.highlight {
		display: grid;
		height: 100%;
		align-content: start;
		gap: 0.5rem;
		padding: 1rem 1.1rem;
		border-radius: 0.9rem;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.highlight-meta {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.75rem;
		font-weight: 650;
	}
	.highlight-text {
		font-size: 0.9375rem;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.highlight-text :global(code) {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.85em;
	}
	.highlight-text :global(strong) {
		font-weight: 650;
	}
	@media (hover: hover) and (pointer: fine) {
		.highlight {
			transition: transform var(--theme-duration-normal) var(--marketing-ease-out);
		}
		.highlight:hover {
			transform: translateY(-2px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.highlight {
			transition: none;
		}
		.highlight:hover {
			transform: none;
		}
	}

	.releases-end a {
		display: inline-flex;
		min-height: 2.75rem;
		align-items: center;
		gap: 0.4rem;
		margin-top: 2rem;
		border-radius: 0.5rem;
		color: var(--primary);
		font-size: 0.875rem;
		font-weight: 650;
	}
	.releases-end a :global(svg) {
		width: 1rem;
		height: 1rem;
	}

	@media (min-width: 48rem) {
		.highlights ul {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.release {
			grid-template-columns: 11rem minmax(0, 1fr);
			gap: clamp(2rem, 5vw, 4rem);
			padding-block: 2.5rem;
		}
		.release-rail {
			position: sticky;
			top: 6rem;
			flex-direction: column;
			align-self: start;
			gap: 0.35rem;
		}
	}
</style>
