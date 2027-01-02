<script lang="ts">
	import { resolve } from '$app/paths';
	import { reveal, STAGGER_MS } from '../motion/reveal';
	import Assistants from './Assistants.svelte';
	import Terminal from './Terminal.svelte';
	import AnalyticsTile from './tiles/AnalyticsTile.svelte';
	import CalendarTile from './tiles/CalendarTile.svelte';
	import ImageTile from './tiles/ImageTile.svelte';
	import InboxTile from './tiles/InboxTile.svelte';
	import LinksTile from './tiles/LinksTile.svelte';
	import PhonesTile from './tiles/PhonesTile.svelte';
	import VideoTile from './tiles/VideoTile.svelte';
	import WorkflowTile from './tiles/WorkflowTile.svelte';

	/** `at` picks the stretch of coast behind each window. */
	const daily = [
		{
			title: 'See your whole week before Monday starts',
			text: 'Pick a time, or drop the post in your next open slot.',
			href: 'https://openpo.st/docs/guides/scheduling',
			at: '2% 66%',
			Tile: CalendarTile
		},
		{
			title: 'Answer people without opening the feed',
			text: 'Comments and messages in one quiet inbox, from the networks that share them.',
			href: 'https://openpo.st/docs/guides/inbox',
			at: '40% 60%',
			Tile: InboxTile
		},
		{
			title: 'Track link clicks by post and network',
			text: 'Choose Track to give each account its own short link on your domain.',
			href: 'https://openpo.st/docs/guides/tracked-links',
			at: '68% 68%',
			Tile: LinksTile
		},
		{
			title: 'Know what worked before you write the next one',
			text: 'Then turn your best post into a new draft.',
			href: 'https://openpo.st/docs/guides/analytics',
			at: '100% 66%',
			Tile: AnalyticsTile
		}
	];
</script>

<section class="features marketing-shell" aria-label="Features">
	<ul class="pair">
		{#each daily as { title, text, href, at, Tile }, index (title)}
			<li use:reveal={{ delay: (index % 2) * STAGGER_MS }}>
				<div class="wall" style:--at={at}><div class="window"><Tile /></div></div>
				{@render words(title, text, href)}
			</li>
		{/each}
		<li class="wide" use:reveal>
			<div class="wall phones" style:--at="50% 60%"><PhonesTile /></div>
			{@render words(
				'Check today, reply and put the phone back down',
				'Download the free Android app, or open the web app in your browser on iPhone; there’s no App Store release yet.',
				'https://openpo.st/docs/guides/mobile-app'
			)}
		</li>
	</ul>

	<ul class="pair editors">
		<li use:reveal>
			<div class="wall evening" style:--at="30% 52%">
				<div class="window"><VideoTile /></div>
			</div>
			{@render words(
				'Cut the awkward pauses and caption the rest',
				'A free video editor in your browser. No account and no watermark.',
				resolve('/tools/[slug]', { slug: 'social-media-video-editor' })
			)}
		</li>
		<li use:reveal={{ delay: STAGGER_MS }}>
			<div class="wall" style:--at="88% 62%">
				<div class="window"><ImageTile /></div>
			</div>
			{@render words(
				'Make the graphic without opening Canva',
				'Also free. Also no watermark.',
				resolve('/tools/[slug]', { slug: 'social-media-image-editor' })
			)}
		</li>
	</ul>

	<Assistants />

	<ul class="pair machines">
		<li use:reveal>
			<div class="wall evening" style:--at="56% 58%">
				<div class="window"><Terminal /></div>
			</div>
			{@render words(
				'Schedule the launch post right after git push',
				'There’s a CLI, an API and an n8n node, on every plan.',
				'https://openpo.st/docs/automate'
			)}
		</li>
		<li use:reveal={{ delay: STAGGER_MS }}>
			<div class="wall" style:--at="0% 74%">
				<div class="window whole"><WorkflowTile /></div>
			</div>
			{@render words(
				'Never forget to announce a release again',
				'Start from a GitHub release, an RSS feed or a schedule, and approve the posts before they go out.',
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
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: clamp(1.5rem, 3vw, 2.5rem);
	}
	/* The chat is a section of its own between the rows. */
	.features > :global(.assistants) {
		margin-block: clamp(3rem, 6vw, 5rem);
	}
	.pair {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1.5rem clamp(1rem, 1.8vw, 1.5rem);
	}
	/*
	 * Each window stands on its own stretch of the coast. Its height is fixed, so what is inside,
	 * pictures too, can wait until it is near the screen.
	 */
	.wall {
		position: relative;
		overflow: clip;
		height: 22.5rem;
		border-radius: var(--landing-radius);
		content-visibility: auto;
	}
	.wall::before {
		position: absolute;
		inset: 0;
		background: url('/assets/marketing/coast-morning-1344.webp') var(--at) / auto 260%;
		content: '';
	}
	.editors .wall {
		height: 28rem;
	}
	.phones {
		height: 23.5rem;
	}
	.phones::before {
		background-repeat: no-repeat;
	}
	@media (max-width: 43.99rem) {
		.machines .wall.evening {
			height: 21.5rem;
		}
		.machines .wall:not(.evening) {
			height: 31rem;
		}
	}
	.wall.evening::before,
	:global(.dark) .wall::before {
		background-image: url('/assets/marketing/coast-evening-1344.webp');
	}
	.window {
		position: absolute;
		inset: 2.75rem min(1.75rem, 8vw) 0;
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
		.wide {
			grid-column: 1 / -1;
		}
		.phones {
			height: 25rem;
		}
		.machines .wall {
			height: 31rem;
		}
	}
	@media (min-width: 60rem) {
		.phones {
			height: 26rem;
		}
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
	}
</style>
