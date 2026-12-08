<script lang="ts">
	import { ArrowRight, Search } from '@lucide/svelte';
	import { marketingGuides, type MarketingGuide } from '@openpost/social-images';
	import { onMount } from 'svelte';
	import { Input } from '@openpost/ui/components/input';
	import { Button } from '@openpost/ui/components/button';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';
	import GuideVisual, { readingMinutes } from './GuideVisual.svelte';
	let { collection = 'all' }: { collection?: 'all' | 'comparisons' } = $props();
	const categories = ['All', 'Publishing', 'Images', 'Video', 'Content guides'] as const;
	let category = $state<string>('All');
	let query = $state('');
	let ready = $state(false);
	onMount(() => {
		ready = true;
	});
	const groupOf = (guide: MarketingGuide) => guide.comparison?.category ?? 'Content guides';
	const entries = $derived(
		marketingGuides.filter((guide) => collection === 'all' || guide.comparison)
	);
	const filtered = $derived(
		entries.filter(
			(guide) =>
				(category === 'All' || groupOf(guide) === category) &&
				(guide.question + ' ' + guide.socialDescription)
					.toLowerCase()
					.includes(query.trim().toLowerCase())
		)
	);
	// The first entry leads the page until the reader filters or searches.
	const featured = $derived(category === 'All' && !query.trim() ? entries[0] : undefined);
	const listed = $derived(filtered.filter((guide) => guide !== featured));
	const groups = $derived(
		[
			{
				id: 'content-guides',
				title: 'Guides',
				lead: 'Step-by-step answers for planning, writing, and scheduling posts.',
				guides: listed.filter((guide) => !guide.comparison)
			},
			{
				id: 'comparisons',
				title: 'Comparisons',
				lead: 'Costs, limits, and when the other tool is the better choice. Competitor facts link to official sources.',
				guides: listed.filter((guide) => guide.comparison)
			}
		].filter((group) => group.guides.length)
	);
	// Columns on a wide screen: the count of 3 or 4 that leaves the fewest empty slots in the
	// last row. Cards in a short last row grow to fill it, so no slot is left empty.
	const columnsFor = (count: number, wide: boolean) => {
		if (wide) return Math.min(count, 2);
		if (count <= 4) return count;
		const empty = (columns: number) => (columns - (count % columns)) % columns;
		return empty(3) < empty(4) ? 3 : 4;
	};
	const titleOf = (guide: MarketingGuide) =>
		guide.comparison ? 'OpenPost vs ' + guide.comparison.name : guide.question;
</script>

<section class="guide-directory marketing-shell" aria-labelledby="directory-title">
	<PageHero
		align="start"
		titleId="directory-title"
		lead={collection === 'comparisons'
			? 'Publishing, images, and video. See what each tool costs, where it fits, and when the other option is better.'
			: 'Practical content guides and tool comparisons. Start with what you need to make, edit, or share.'}
	>
		{#snippet title()}{collection === 'comparisons'
				? 'Compare your tools.'
				: 'Make more of your work.'}<br /><HeroAccent
				>{collection === 'comparisons' ? 'Choose for the job.' : 'Find a better way.'}</HeroAccent
			>{/snippet}
	</PageHero>

	{#if featured}
		<a class="featured focus-ring" href={'/guides/' + featured.slug}>
			<div class="featured-visual"><GuideVisual guide={featured} size="large" /></div>
			<div class="featured-copy">
				<span class="kicker"
					>{featured.comparison ? 'Featured comparison' : 'Start here'} · {readingMinutes(featured)} min
					read</span
				>
				<h2>{titleOf(featured)}</h2>
				<p>{featured.socialDescription}</p>
				<span class="read"
					>{featured.comparison ? 'Compare tools' : 'Read guide'}<ArrowRight
						size={18}
						aria-hidden="true"
					/></span
				>
			</div>
		</a>
	{/if}

	<div class="controls">
		<div class="search">
			<Search size={18} aria-hidden="true" /><Input
				aria-label="Search guides and comparisons"
				type="search"
				disabled={!ready}
				bind:value={query}
				placeholder="Search a tool or a task"
			/>
		</div>
		<div class="categories" role="group" aria-label="Filter resources by category">
			{#each categories.filter((item) => collection === 'all' || item !== 'Content guides') as item (item)}
				<Button
					variant={category === item ? 'secondary' : 'ghost'}
					aria-pressed={category === item}
					disabled={!ready}
					onclick={() => (category = item)}>{item}</Button
				>
			{/each}
		</div>
		<p class="count" role="status">
			{filtered.length}
			{filtered.length === 1 ? 'resource' : 'resources'}
		</p>
	</div>

	{#each groups as group (group.id)}
		<section class="resource-group" aria-labelledby={`${group.id}-title`}>
			<div class="group-heading">
				<h2 id={`${group.id}-title`}>{group.title}</h2>
				<p>{group.lead}</p>
			</div>
			<div
				class="resource-grid"
				class:wide={group.id === 'content-guides'}
				style:--cols={columnsFor(group.guides.length, group.id === 'content-guides')}
			>
				{#each group.guides as guide, index (guide.slug)}
					<a
						class="resource-card focus-ring"
						href={'/guides/' + guide.slug}
						use:reveal={{ delay: (index % 3) * STAGGER_MS }}
					>
						<div class="visual">
							<GuideVisual {guide} />
						</div>
						<div class="card-copy">
							<h3>{titleOf(guide)}</h3>
							<p>{guide.socialDescription}</p>
							<span class="card-meta"
								>{#if guide.comparison}<span class="tag">{guide.comparison.category}</span
									>{/if}<span>{readingMinutes(guide)} min read</span></span
							>
						</div>
					</a>
				{/each}
			</div>
		</section>
	{/each}
	{#if !filtered.length}<div class="empty">
			<h2>No resources match that search.</h2>
			<p>Try a tool name or choose another category.</p>
			<Button
				variant="outline"
				onclick={() => {
					query = '';
					category = 'All';
				}}>Show all resources</Button
			>
		</div>{/if}

	<aside class="directory-footer" aria-label="More resources">
		<p>
			Our local editors are free and need no account. Try one on your own work before you switch.
		</p>
		<div class="footer-links">
			<a class="focus-ring marketing-link" href="/tools"
				>Explore free tools <ArrowRight size={16} aria-hidden="true" /></a
			><a class="focus-ring marketing-link" href={collection === 'all' ? '/comparisons' : '/guides'}
				>{collection === 'all' ? 'All comparisons' : 'Content guides'}
				<ArrowRight size={16} aria-hidden="true" /></a
			>
		</div>
	</aside>
</section>

<style>
	.guide-directory {
		padding-bottom: clamp(4rem, 8vw, 6.5rem);
	}
	.featured {
		display: grid;
		grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 20px;
		background: var(--card);
		transition: border-color var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.featured:hover,
	.resource-card:hover {
		border-color: color-mix(in oklch, var(--foreground) 30%, var(--border));
	}
	.featured-visual {
		min-height: 320px;
	}
	.featured-visual :global(.comparison-visual) {
		height: 100%;
	}
	.featured-copy {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 16px;
		padding: clamp(24px, 4vw, 56px);
	}
	.kicker {
		font-size: 13px;
		font-weight: 600;
		color: var(--muted-foreground);
	}
	.featured h2 {
		font-size: clamp(26px, 2.8vw, 38px);
		font-weight: 550;
		line-height: 1.15;
		letter-spacing: -0.03em;
		text-wrap: balance;
	}
	.featured p {
		font-size: 17px;
		line-height: 1.65;
		color: var(--muted-foreground);
	}
	.read {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		margin-top: 8px;
		font-size: 15px;
		font-weight: 600;
		color: var(--primary);
	}
	.controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 12px 20px;
		margin-top: clamp(48px, 6vw, 72px);
		padding-bottom: 20px;
		border-bottom: 1px solid var(--border);
	}
	.search {
		position: relative;
		flex: 1 1 280px;
		max-width: 400px;
	}
	.search > :global(svg) {
		position: absolute;
		top: 14px;
		left: 14px;
		color: var(--muted-foreground);
	}
	.search :global(input) {
		padding-left: 42px;
		min-height: 46px;
		font-size: 16px;
	}
	.categories {
		display: flex;
		gap: 4px;
		min-width: 0;
	}
	.categories :global(button) {
		min-height: 44px;
		flex: none;
	}
	.count {
		margin-left: auto;
		font-size: 14px;
		color: var(--muted-foreground);
	}
	.resource-group {
		margin-top: clamp(40px, 5vw, 64px);
	}
	.group-heading {
		display: grid;
		gap: 8px;
		margin-bottom: 28px;
	}
	.group-heading h2,
	.empty h2 {
		font-size: clamp(26px, 2.6vw, 34px);
		font-weight: 550;
		letter-spacing: -0.03em;
	}
	.group-heading p {
		max-width: 52ch;
		font-size: 17px;
		line-height: 1.6;
		color: var(--muted-foreground);
	}
	/* A wrapping row: each card takes 1/--cols of the row, never narrower than --min, and the
	   cards in a short last row grow to fill it. Cards in one row share the tallest height. */
	.resource-grid {
		--gap: 28px;
		--min: 270px;
		display: flex;
		flex-wrap: wrap;
		gap: var(--gap);
	}
	.resource-grid.wide {
		--min: 420px;
	}
	.resource-grid > :global(*) {
		flex: 1 1
			max(min(100%, var(--min)), calc((100% - (var(--cols) - 1) * var(--gap)) / var(--cols)));
		min-width: 0;
	}
	/* The card title already names both products; the captions under the logos repeat it. */
	.visual :global(.comparison-visual .product > span) {
		display: none;
	}
	.resource-card {
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 16px;
		background: var(--card);
		transition: border-color var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.visual {
		height: 190px;
		overflow: hidden;
	}
	.visual :global(.comparison-visual) {
		height: 100%;
		min-height: 0;
	}
	.card-copy {
		display: flex;
		flex: 1;
		flex-direction: column;
		padding: 24px;
	}
	h3 {
		font-size: 20px;
		font-weight: 550;
		line-height: 1.3;
		letter-spacing: -0.02em;
		text-wrap: balance;
	}
	.card-copy p {
		margin-top: 10px;
		font-size: 16px;
		line-height: 1.6;
		color: var(--muted-foreground);
	}
	.card-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 12px;
		margin-top: auto;
		padding-top: 18px;
		font-size: 13px;
		color: var(--muted-foreground);
	}
	.tag {
		padding: 2px 10px;
		border: 1px solid var(--border);
		border-radius: 999px;
		font-weight: 600;
		color: var(--foreground);
	}
	.empty {
		padding-block: 56px;
	}
	.empty p {
		margin-block: 12px 24px;
		color: var(--muted-foreground);
	}
	.directory-footer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px 32px;
		margin-top: clamp(48px, 6vw, 72px);
		padding-top: 24px;
		border-top: 1px solid var(--border);
	}
	.directory-footer p {
		max-width: 52ch;
		font-size: 16px;
		line-height: 1.6;
		color: var(--muted-foreground);
	}
	.footer-links {
		display: flex;
		flex-wrap: wrap;
		gap: 0 28px;
	}
	@media (max-width: 860px) {
		.featured {
			grid-template-columns: 1fr;
		}
		.featured-visual {
			min-height: 240px;
		}
	}
	@media (max-width: 639px) {
		.controls {
			display: grid;
			grid-template-columns: minmax(0, 1fr);
		}
		.search {
			max-width: none;
		}
		/* One swipeable row; the padding keeps focus rings inside the scroller. */
		.categories {
			overflow-x: auto;
			scrollbar-width: none;
			margin-inline: -6px;
			padding: 6px;
		}
		.categories::-webkit-scrollbar {
			display: none;
		}
		.count {
			margin-left: 0;
		}
		.featured-visual {
			min-height: 220px;
		}
		.visual {
			height: 172px;
		}
		.card-copy {
			padding: 20px;
		}
	}
</style>
