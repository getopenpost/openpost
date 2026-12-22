<script lang="ts">
	import { resolve } from '$app/paths';
	import { reveal, STAGGER_MS } from '../motion/reveal';
	import Terminal from './Terminal.svelte';
	import AnalyticsTile from './tiles/AnalyticsTile.svelte';
	import CalendarTile from './tiles/CalendarTile.svelte';
	import ImageTile from './tiles/ImageTile.svelte';
	import InboxTile from './tiles/InboxTile.svelte';
	import VideoTile from './tiles/VideoTile.svelte';
	import WorkflowTile from './tiles/WorkflowTile.svelte';

	/** `at` picks the stretch of coast behind each window. */
	const daily = [
		{
			title: 'Plan your week on one calendar',
			text: 'Pick a time, or drop the post in your next open slot.',
			href: 'https://openpo.st/docs/guides/scheduling',
			at: '2% 66%',
			Tile: CalendarTile
		},
		{
			title: 'Reply to comments from one inbox',
			text: 'Comments and messages from the accounts that support them.',
			href: 'https://openpo.st/docs/guides/inbox',
			at: '40% 60%',
			Tile: InboxTile
		},
		{
			title: 'See what actually got read',
			text: 'Then turn your best post into a new draft.',
			href: 'https://openpo.st/docs/guides/analytics',
			at: '100% 66%',
			Tile: AnalyticsTile
		}
	];
</script>

<section id="features" class="features marketing-shell" aria-label="Features">
	<ul class="daily">
		{#each daily as { title, text, href, at, Tile }, index (title)}
			<li use:reveal={{ delay: index * STAGGER_MS }}>
				<div class="wall" style:--at={at}><div class="window"><Tile /></div></div>
				{@render words(title, text, href)}
			</li>
		{/each}
	</ul>

	<ul class="pair editors">
		<li use:reveal>
			<div class="wall evening" style:--at="30% 52%">
				<div class="window"><VideoTile /></div>
			</div>
			{@render words(
				'Cut and caption the video before you post',
				'The Video Editor is free in your browser, with no account and no watermark.',
				resolve('/tools/[slug]', { slug: 'social-media-video-editor' })
			)}
		</li>
		<li use:reveal={{ delay: STAGGER_MS }}>
			<div class="wall" style:--at="88% 62%">
				<div class="window"><ImageTile /></div>
			</div>
			{@render words(
				'Make the image to go with it',
				'The Image Editor is free too.',
				resolve('/tools/[slug]', { slug: 'social-media-image-editor' })
			)}
		</li>
	</ul>

	<ul class="pair machines">
		<li use:reveal>
			<div class="wall evening" style:--at="56% 58%">
				<div class="window"><Terminal /></div>
			</div>
			{@render words(
				'Let your AI assistant or terminal do the posting',
				'Use the MCP server, CLI, API, or n8n.',
				'https://openpo.st/docs/automate'
			)}
		</li>
		<li use:reveal={{ delay: STAGGER_MS }}>
			<div class="wall" style:--at="0% 74%">
				<div class="window whole"><WorkflowTile /></div>
			</div>
			{@render words(
				'Turn big releases into posts you approve',
				'Start from a GitHub release, an RSS feed, or a schedule, and add your own conditions.',
				'https://openpo.st/docs/workflows'
			)}
		</li>
	</ul>
</section>

{#snippet words(title: string, text: string, href: string)}
	<a class="words" {href} data-sveltekit-reload={href.startsWith('https:') || undefined}>
		<h2>{title}</h2>
		<p>{text}</p>
	</a>
{/snippet}

<style>
	.features {
		scroll-margin-top: 5rem;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: clamp(1.5rem, 3vw, 2.5rem);
	}
	.daily,
	.pair {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1.5rem clamp(1rem, 1.8vw, 1.5rem);
	}
	/* Each window stands on its own stretch of the coast. */
	.wall {
		position: relative;
		overflow: clip;
		height: 22.5rem;
		border-radius: var(--landing-radius);
		background: url('/assets/marketing/coast-morning-1344.webp') var(--at) / auto 260%;
	}
	.editors .wall {
		height: 28rem;
	}
	@media (max-width: 43.99rem) {
		.machines .wall.evening {
			height: 18rem;
		}
		.machines .wall:not(.evening) {
			height: 31rem;
		}
	}
	.wall.evening,
	:global(.dark) .wall {
		background-image: url('/assets/marketing/coast-evening-1344.webp');
	}
	.window {
		position: absolute;
		inset: 2.75rem 1.75rem 0;
		overflow: clip;
		border-radius: 0.875rem 0.875rem 0 0;
		background: var(--card);
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--art-shade) 14%, transparent),
			0 1.5rem 3rem -0.5rem color-mix(in oklab, var(--art-shade) 45%, transparent);
	}
	.window.whole {
		inset: 1.75rem 1rem;
		border-radius: 0.875rem;
	}
	.words {
		display: block;
		padding: 1.125rem 0.25rem 0.5rem;
		border-radius: 0.5rem;
	}
	.words:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	h2 {
		font-size: clamp(1.25rem, 1.7vw, 1.5rem);
		font-weight: 550;
		line-height: 1.2;
		letter-spacing: -0.022em;
		text-wrap: balance;
	}
	p {
		margin-top: 0.5rem;
		line-height: 1.5;
		color: var(--muted-foreground);
		text-wrap: pretty;
	}
	@media (hover: hover) and (pointer: fine) {
		.words:hover h2 {
			text-decoration: underline;
			text-decoration-thickness: 1px;
			text-underline-offset: 5px;
		}
	}
	@media (min-width: 44rem) {
		.pair {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.machines .wall {
			height: 31rem;
		}
	}
	@media (min-width: 60rem) {
		.editors {
			grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
		}
		.editors .wall {
			height: 34rem;
		}
		.machines {
			grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
		}
		.machines .wall {
			height: 25rem;
		}
		.daily {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
</style>
