<script lang="ts">
	import { resolve } from '$app/paths';
	import { crossPostingSlug, marketingGuides } from '@openpost/social-images/marketing';
	import { Button } from '@openpost/ui/components/button';
	import { ArrowRight, ArrowLeft } from '@lucide/svelte';
	import HeroCoast from '../../_components/HeroCoast.svelte';
	import GuideVisual, { readingMinutes } from '../GuideVisual.svelte';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
	const back = $derived.by(() => {
		if (data.guide.pair)
			return {
				href: resolve('/guides/[slug]', { slug: crossPostingSlug }),
				label: 'All networks'
			};
		if (data.guide.comparison) return { href: '/comparisons', label: 'All comparisons' };
		return { href: resolve('guides'), label: 'All guides' };
	});
	const relatedGuides = $derived.by(() => {
		const { pair } = data.guide;
		if (pair) {
			// The way back first, then others from the same network or to it.
			const closeness = (other: typeof pair) =>
				other.from === pair.to && other.to === pair.from
					? 0
					: other.from === pair.from
						? 1
						: other.to === pair.to
							? 2
							: 3;
			return marketingGuides
				.flatMap((guide) =>
					guide.pair && guide.slug !== data.guide.slug
						? [{ guide, rank: closeness(guide.pair) }]
						: []
				)
				.sort((a, b) => a.rank - b.rank)
				.slice(0, 3)
				.map(({ guide }) => guide);
		}
		const otherGuides = marketingGuides.filter(
			(guide) => guide.slug !== data.guide.slug && !guide.pair
		);
		const sameCategory = otherGuides.filter(
			(guide) => guide.comparison?.category === data.guide.comparison?.category
		);
		return (
			sameCategory.length ? sameCategory : otherGuides.filter((guide) => guide.comparison?.toolHref)
		).slice(0, 3);
	});
	const reviewDateFormat = new Intl.DateTimeFormat('en-GB', {
		day: 'numeric',
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC'
	});
</script>

<article class="guide-article">
	<div class="marketing-shell">
		<header class="guide-hero">
			<HeroCoast />
			<div class="hero-copy">
				<a
					href={back.href}
					class="focus-ring inline-flex min-h-11 items-center gap-2 rounded-md text-sm text-primary"
				>
					<ArrowLeft size={16} aria-hidden="true" />
					{back.label}
				</a>

				<h1 class="guide-title mt-5">{data.guide.question}</h1>
				<p class="mt-6 text-sm text-muted-foreground">
					By OpenPost · Reviewed
					<time datetime={data.guide.reviewedAt}>
						{reviewDateFormat.format(new Date(data.guide.reviewedAt))}
					</time>
					· {readingMinutes(data.guide)} min read
				</p>
				<p class="marketing-copy mt-6">{data.guide.answer}</p>
			</div>
			<div class="hero-visual">
				<GuideVisual guide={data.guide} />
			</div>
		</header>
		<div class="guide-layout">
			<div class="max-w-3xl min-w-0">
				{#if !data.guide.comparison || data.guide.comparison.category === 'Publishing'}
					<aside class="readiness" aria-label="OpenPost Hosted readiness">
						<h2 class="text-base font-semibold">Check your networks before you plan a launch</h2>
						<p class="mt-3 leading-7 text-muted-foreground">
							Posting, inbox, and analytics depend on your account type and format. Check network
							requirements and live-account readiness before you schedule.
						</p>
						<a
							href="/platforms"
							class="focus-ring mt-2 inline-flex min-h-11 items-center rounded-md text-sm font-medium text-primary"
						>
							See what works on each network →
						</a>
					</aside>
				{/if}
				{#each data.guide.sections as section, i (section.title)}
					<section id={`section-${i}`} class="mt-10 scroll-mt-28">
						<h2 class="text-2xl font-semibold tracking-tight">
							{section.title}
						</h2>
						<p class="section-text mt-4 text-muted-foreground">{section.text}</p>
						{#if section.table}
							<table class="guide-table mt-6">
								<caption class="mb-3 text-start text-sm font-medium">
									{section.table.caption}
								</caption>
								<thead>
									<tr>
										{#each section.table.columns as column (column)}
											<th scope="col">{column}</th>
										{/each}
									</tr>
								</thead>
								<tbody>
									{#each section.table.rows as row (row[0])}
										<tr>
											<th scope="row">{row[0]}</th>
											{#each row.slice(1) as cell, column (column)}
												<td>
													<span class="cell-label" aria-hidden="true">
														{section.table.columns[column + 1]}
													</span>
													{cell}
												</td>
											{/each}
										</tr>
									{/each}
								</tbody>
							</table>
						{/if}
						{#if section.items}
							<ul class="section-text mt-4 list-disc space-y-3 ps-5 text-muted-foreground">
								{#each section.items as item (item)}<li>{item}</li>{/each}
							</ul>
						{/if}
						{#if section.links}
							<ul class="section-links mt-4" class:columns={section.links.length > 3}>
								{#each section.links as link (link.href)}
									<li>
										<a
											href={link.href}
											class="focus-ring inline-flex min-h-11 items-center gap-2 rounded-md font-medium text-primary underline-offset-4 hover:underline"
										>
											{link.label}<ArrowRight size={16} aria-hidden="true" />
										</a>
									</li>
								{/each}
							</ul>
						{/if}
					</section>
				{/each}
				<section class="mt-10 border-t pt-7" aria-labelledby="sources-title">
					<h2 id="sources-title" class="text-xl font-semibold">Sources</h2>
					<ul class="mt-3">
						{#each data.guide.sources as source (source.href)}
							<li>
								<a
									href={source.href}
									class="focus-ring inline-flex min-h-11 items-center rounded-md py-2 text-primary underline underline-offset-4"
								>
									{source.label}
								</a>
							</li>
						{/each}
					</ul>
				</section>
				{#if data.guide.next.href !== data.guide.comparison?.toolHref}
					<div class="mt-8">
						<Button href={data.guide.next.href} size="lg">{data.guide.next.label}</Button>
					</div>
				{/if}
			</div>
			<aside class="guide-sidebar" aria-label="Reading tools">
				<div class="sidebar-section">
					<a
						class="sidebar-link focus-ring text-primary"
						href={data.guide.comparison?.toolHref ?? '/tools'}
					>
						{data.guide.comparison?.toolLabel ?? 'Try the free tools'}<ArrowRight
							size={16}
							aria-hidden="true"
						/>
					</a>
					<p class="text-sm leading-6 text-muted-foreground">
						Free in your browser, with no account.
					</p>
				</div>
				<nav aria-label="On this page" class="sidebar-section">
					<h2 class="text-sm font-semibold">On this page</h2>
					<ul class="mt-3">
						{#each data.guide.sections as section, i (section.title)}
							<li><a class="sidebar-link focus-ring" href={'#section-' + i}>{section.title}</a></li>
						{/each}
						<li><a class="sidebar-link focus-ring" href="#sources-title">Sources</a></li>
					</ul>
				</nav>
				<nav aria-label="Related guides" class="sidebar-section">
					<h2 class="text-sm font-semibold">Related guides</h2>
					<ul class="mt-4 space-y-3">
						{#each relatedGuides as guide (guide.slug)}
							<li>
								<a
									href={resolve('/guides/[slug]', { slug: guide.slug })}
									class="sidebar-link focus-ring"
								>
									{guide.question}
								</a>
							</li>
						{/each}
					</ul>
				</nav>
			</aside>
		</div>
	</div>
</article>

<style>
	.guide-article {
		padding-block: 64px 100px;
	}
	.guide-hero {
		/* The words take more of the width here than on other pages. */
		--coast-width: 44vw;
		position: relative;
		isolation: isolate;
		display: grid;
		grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
		align-items: center;
		gap: 56px;
		padding-bottom: 48px;
		border-bottom: 1px solid var(--border);
	}
	.guide-title {
		font-size: clamp(32px, 4vw, 56px);
		font-weight: 550;
		line-height: 1.12;
		letter-spacing: -0.03em;
		text-wrap: balance;
	}
	.hero-visual {
		overflow: hidden;
		border-radius: 12px;
		min-width: 0;
		height: 280px;
		background: var(--marketing-blue);
	}
	.hero-visual :global(.comparison-visual) {
		height: 100%;
	}
	.guide-layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 280px;
		gap: 72px;
		margin-top: 48px;
	}
	.readiness {
		border-radius: 12px;
		padding: 24px;
		background: var(--marketing-section);
	}
	.guide-sidebar {
		align-self: start;
		position: sticky;
		top: 96px;
	}
	.sidebar-section {
		border-top: 1px solid var(--border);
		padding-block: 20px;
	}
	.sidebar-link {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 44px;
		border-radius: 4px;
		padding-block: 8px;
		font-size: 13px;
		line-height: 1.6;
		color: var(--muted-foreground);
	}
	.sidebar-link:hover {
		color: var(--primary);
	}
	.sidebar-link.text-primary {
		color: var(--primary);
	}
	@media (max-width: 1023px) {
		.guide-hero {
			gap: 32px;
		}
		.guide-layout {
			grid-template-columns: minmax(0, 1fr) 230px;
			gap: 32px;
		}
	}
	@media (max-width: 767px) {
		.guide-article {
			padding-block: 32px 64px;
		}
		.guide-hero,
		.guide-layout {
			grid-template-columns: 1fr;
			gap: 28px;
		}
		.hero-visual {
			height: 200px;
		}
		.guide-sidebar {
			position: static;
		}
		.guide-layout {
			margin-top: 32px;
		}
	}
	.guide-table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.875rem;
		line-height: 1.6;
	}
	.guide-table th,
	.guide-table td {
		border-bottom: 1px solid var(--border);
		padding: 1rem 0.75rem;
		text-align: start;
		vertical-align: top;
	}
	.guide-table th {
		font-weight: 600;
	}
	.guide-table td {
		color: var(--muted-foreground);
	}
	.cell-label {
		display: none;
	}
	.section-text {
		font-size: 17px;
		line-height: 1.7;
	}
	.section-links.columns {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr));
		column-gap: 24px;
	}
	.guide-table caption {
		font-size: 15px;
	}
	.guide-table tbody th {
		color: var(--foreground);
	}
	/* Each row becomes a card on narrow screens: the plan or tool name leads, every cell keeps its column label. */
	@media (max-width: 639px) {
		.guide-table thead {
			position: absolute;
			width: 1px;
			height: 1px;
			padding: 0;
			overflow: hidden;
			clip-path: inset(50%);
		}
		.guide-table tbody,
		.guide-table tr,
		.guide-table th,
		.guide-table td {
			display: block;
		}
		.guide-table tbody {
			display: grid;
			gap: 0.75rem;
		}
		.guide-table tbody tr {
			padding: 0.25rem 1rem 0.75rem;
			border: 1px solid var(--border);
			border-radius: 12px;
			background: var(--card);
		}
		.guide-table tbody th {
			padding: 0.75rem 0 0.5rem;
			border-bottom: 1px solid var(--border);
			font-size: 1.0625rem;
		}
		.guide-table td {
			display: grid;
			grid-template-columns: minmax(0, 7.5rem) minmax(0, 1fr);
			gap: 0.75rem;
			border: 0;
			padding: 0.5rem 0;
			font-size: 0.9375rem;
			color: var(--foreground);
		}
		.cell-label {
			display: block;
			font-weight: 500;
			color: var(--muted-foreground);
		}
	}
</style>
