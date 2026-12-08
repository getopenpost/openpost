<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { marketingGuides } from '@openpost/social-images';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import PostizSocialLogo from './PostizSocialLogo.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';
	import { tools, userDocsUrl } from '../_marketing';
	const featuredTools = [
		'social-media-image-editor',
		'social-media-video-editor',
		'thread-splitter',
		'multi-platform-character-counter'
	].map((slug) => tools.find((tool) => tool.slug === slug)!);
	const featuredGuides = [
		'schedule-social-media-posts-on-multiple-platforms',
		'openpost-vs-buffer',
		'openpost-vs-photoshop'
	].map((slug) => {
		const guide = marketingGuides.find((entry) => entry.slug === slug)!;
		return {
			slug,
			title: guide.comparison ? `OpenPost vs ${guide.comparison.name}` : guide.question
		};
	});
	const helpLinks = [
		{ label: 'Get started', href: userDocsUrl },
		{ label: 'Connect your accounts', href: 'https://openpo.st/docs/guides/accounts' },
		{ label: 'Schedule a post', href: 'https://openpo.st/docs/guides/scheduling' }
	];
	const platforms = ['bluesky', 'linkedin', 'instagram', 'youtube', 'mastodon'] as const;
</script>

<section class="resources marketing-shell section-pad" aria-labelledby="resources-title">
	<h2 id="resources-title" class="section-heading" use:reveal>A few useful starting points.</h2>
	<div class="resource-grid">
		<div class="cell tools-cell" use:reveal>
			<div data-dither-panel use:ditherSurface class="card tools">
				<a href="/tools" class="card-heading focus-ring">
					<h3>Free tools</h3>
					<ArrowUpRight size={22} />
				</a>
				<p>Edit media, split a thread, or check a post before you send it.</p>
				<ul class="links">
					{#each featuredTools as tool (tool.slug)}
						<li><a class="focus-ring" href={`/tools/${tool.slug}`}>{tool.name}</a></li>
					{/each}
				</ul>
			</div>
		</div>
		<div class="cell guides-cell" use:reveal={{ delay: STAGGER_MS }}>
			<div data-dither-panel use:ditherSurface class="card guides">
				<a href="/guides" class="card-heading focus-ring">
					<h3>Guides & comparisons</h3>
					<ArrowUpRight size={22} />
				</a>
				<p>Practical ways to make and share your work.</p>
				<ul class="links">
					{#each featuredGuides as guide (guide.slug)}
						<li><a class="focus-ring" href={`/guides/${guide.slug}`}>{guide.title}</a></li>
					{/each}
				</ul>
			</div>
		</div>
		<div class="cell help-cell" use:reveal={{ delay: STAGGER_MS * 2 }}>
			<div data-dither-panel use:ditherSurface class="card help">
				<a href={userDocsUrl} class="card-heading focus-ring" data-sveltekit-reload>
					<h3>A little help</h3>
					<ArrowUpRight size={22} />
				</a>
				<p>Short guides for when you need one.</p>
				<ul class="links">
					{#each helpLinks as link (link.href)}
						<li><a class="focus-ring" href={link.href} data-sveltekit-reload>{link.label}</a></li>
					{/each}
				</ul>
			</div>
		</div>
		<div class="cell platforms-cell" use:reveal={{ delay: STAGGER_MS * 3 }}>
			<div data-dither-panel use:ditherSurface class="card platforms">
				<a href="/platforms" class="card-heading focus-ring">
					<h3>Know your channels</h3>
					<ArrowUpRight size={22} />
				</a>
				<p>Ideas, formats, and posting options for your business.</p>
				<div class="platform-art" aria-hidden="true">
					{#each platforms as platform (platform)}<PostizSocialLogo {platform} />{/each}
				</div>
			</div>
		</div>
	</div>
</section>

<style>
	.resources {
		/* Neighbouring sections already carry a full band; one rhythm, not two. */
		padding-block: clamp(1.5rem, 3vw, 3rem);
	}
	h2 {
		margin-bottom: 36px;
	}
	.resource-grid {
		display: grid;
		grid-template-columns: repeat(12, minmax(0, 1fr));
		gap: 20px;
	}
	.tools-cell,
	.platforms-cell {
		grid-column: span 5;
	}
	.guides-cell,
	.help-cell {
		grid-column: span 7;
	}
	.cell {
		display: grid;
		min-width: 0;
	}
	.card {
		position: relative;
		display: flex;
		flex-direction: column;
		min-width: 0;
		padding: 28px;
		border-radius: 14px;
		overflow: hidden;
		transition: transform var(--theme-duration-slow, 240ms) var(--marketing-ease-out);
	}
	.tools {
		background-color: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.guides {
		background-color: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.help {
		background-color: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.platforms {
		background-color: var(--marketing-section);
		color: var(--foreground);
	}
	.card-heading {
		display: flex;
		justify-content: space-between;
		align-items: start;
		gap: 16px;
		border-radius: 6px;
		color: inherit;
	}
	/* The heading link covers the card; the inner links sit above it. */
	.card-heading::after {
		content: '';
		position: absolute;
		inset: 0;
	}
	.card-heading :global(svg) {
		flex-shrink: 0;
	}
	h3 {
		font-size: 24px;
		letter-spacing: -0.025em;
		font-weight: 550;
		line-height: 1.2;
		text-decoration: underline;
		text-decoration-color: transparent;
		text-underline-offset: 5px;
		transition: text-decoration-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	p {
		margin-top: 10px;
		line-height: 1.6;
		font-size: 15px;
		max-width: 48ch;
	}
	.links {
		position: relative;
		margin-top: auto;
		padding: 24px 0 0;
		list-style: none;
	}
	.links li + li {
		border-top: 1px solid color-mix(in oklch, currentColor 18%, transparent);
	}
	.links a {
		position: relative;
		z-index: 1;
		display: flex;
		align-items: center;
		min-height: 48px;
		padding-block: 10px;
		border-radius: 4px;
		font-size: 16px;
		font-weight: 500;
		line-height: 1.4;
		color: inherit;
		text-decoration: underline;
		text-decoration-color: transparent;
		text-underline-offset: 4px;
		transition: text-decoration-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.links a:hover,
	.links a:focus-visible {
		text-decoration-color: currentColor;
	}
	.card:focus-within h3 {
		text-decoration-color: currentColor;
	}
	.platform-art {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 16px;
		margin-top: auto;
		padding-top: 32px;
	}
	.platform-art :global(img) {
		width: 30px;
		height: 30px;
	}
	.card:active {
		transform: scale(0.99);
	}
	@media (hover: hover) and (pointer: fine) {
		.card:hover {
			transform: translateY(-2px);
		}
		.card:hover h3 {
			text-decoration-color: currentColor;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.card {
			transition: none;
		}
		.card:hover,
		.card:active {
			transform: none;
		}
	}
	@media (max-width: 900px) {
		.tools-cell,
		.platforms-cell,
		.guides-cell,
		.help-cell {
			grid-column: span 6;
		}
	}
	@media (max-width: 760px) {
		.resource-grid {
			grid-template-columns: minmax(0, 1fr);
			gap: 16px;
		}
		.tools-cell,
		.platforms-cell,
		.guides-cell,
		.help-cell {
			grid-column: auto;
		}
		.card {
			padding: 24px;
		}
	}
</style>
