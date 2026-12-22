<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import { reveal, STAGGER_MS } from '../motion/reveal';
	import Crop from './Crop.svelte';
	import Terminal from './Terminal.svelte';

	const daily = [
		{
			title: 'Plan your week on one calendar',
			text: 'Pick a time, or drop the post in your next open slot.',
			href: 'https://openpo.st/docs/guides/scheduling',
			crop: {
				capture: 'calendar-detail' as const,
				alt: 'Scheduled posts on the OpenPost calendar',
				x: 316,
				y: 196,
				width: 1064,
				ratio: 2128 / 1548,
				zoom: 0.92
			}
		},
		{
			title: 'Reply to comments from one inbox',
			text: 'Comments and messages from the accounts that support them.',
			href: 'https://openpo.st/docs/guides/inbox',
			crop: {
				capture: 'inbox' as const,
				alt: 'Comments from Instagram and Facebook in the OpenPost inbox',
				x: 316,
				y: 264,
				zoom: 0.92
			}
		},
		{
			title: 'See what actually got read',
			text: 'Then turn your best post into a new draft.',
			href: 'https://openpo.st/docs/guides/analytics',
			crop: {
				capture: 'analytics-detail' as const,
				alt: 'Visibility by day and network in OpenPost analytics',
				x: 540,
				y: 8,
				width: 1022,
				ratio: 2044 / 640,
				zoom: 0.9
			}
		}
	];
</script>

<section id="features" class="features marketing-shell" aria-label="Features">
	<ul class="daily">
		{#each daily as item, index (item.title)}
			<li class="card" use:reveal={{ delay: index * STAGGER_MS }}>
				<div class="shot"><Crop {...item.crop} /></div>
				<div class="words">
					<h2>{@render guide(item.title, item.href)}</h2>
					<p>{item.text}</p>
				</div>
			</li>
		{/each}
	</ul>

	<article class="card studio" aria-labelledby="studio-title" use:reveal>
		<div class="words">
			<h2 id="studio-title">Edit the images and video before you post</h2>
			<p>Both editors are free in your browser, with no account and no watermark.</p>
			<div class="links">
				<a
					class="focus-ring tool"
					href={resolve('/tools/[slug]', { slug: 'social-media-image-editor' })}
					>Open Image Editor <ArrowRight size={16} aria-hidden="true" /></a
				>
				<a
					class="focus-ring tool"
					href={resolve('/tools/[slug]', { slug: 'social-media-video-editor' })}
					>Open Video Editor <ArrowRight size={16} aria-hidden="true" /></a
				>
			</div>
		</div>
		<div class="shot">
			<Crop
				capture="image-editor"
				alt="A photo of an orange Lisbon tram open in the OpenPost Image Editor"
				zoom={0.62}
			/>
		</div>
	</article>

	<div class="pair">
		<article class="card" aria-labelledby="workflow-title" use:reveal>
			<div class="shot">
				<Crop
					capture="workflows"
					alt="A workflow that sends breaking releases through writing, approval, and scheduling"
					x={104}
					y={286}
					zoom={0.64}
				/>
			</div>
			<div class="words">
				<h2 id="workflow-title">
					{@render guide(
						'Turn every release into a draft you approve',
						'https://openpo.st/docs/workflows'
					)}
				</h2>
				<p>Start from a GitHub release, an RSS feed, or a schedule.</p>
			</div>
		</article>
		<article class="card" aria-labelledby="agent-title" use:reveal={{ delay: STAGGER_MS }}>
			<div class="shot"><Terminal /></div>
			<div class="words">
				<h2 id="agent-title">
					{@render guide(
						'Let your AI assistant or terminal do the posting',
						'https://openpo.st/docs/automate'
					)}
				</h2>
				<p>Use the MCP server, CLI, API, or n8n.</p>
			</div>
		</article>
	</div>
</section>

<!-- The heading is the link, and the whole card answers to it. -->
{#snippet guide(label: string, href: string)}
	<a class="guide" {href} data-sveltekit-reload>{label}</a>
{/snippet}

<style>
	.features {
		scroll-margin-top: 5rem;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: clamp(0.875rem, 1.6vw, 1.25rem);
	}
	.daily,
	.pair {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: inherit;
	}
	.card {
		position: relative;
		display: flex;
		flex-direction: column;
		overflow: clip;
		border-radius: var(--landing-radius);
		background: var(--marketing-section);
	}
	.shot {
		height: 17.5rem;
		margin: 0.625rem 0.625rem 0;
		overflow: clip;
		border-radius: calc(var(--landing-radius) - 0.5rem);
		background: var(--card);
		box-shadow: 0 0 0 1px color-mix(in oklab, var(--foreground) 7%, transparent);
	}
	.words {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: start;
		padding: 1.25rem 1.375rem 1.5rem;
	}
	h2 {
		font-size: clamp(1.25rem, 1.7vw, 1.5rem);
		font-weight: 550;
		line-height: 1.2;
		letter-spacing: -0.022em;
		text-wrap: balance;
	}
	.words p {
		margin-top: 0.5rem;
		line-height: 1.5;
		color: var(--muted-foreground);
		text-wrap: pretty;
	}
	.guide::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
	}
	.guide:focus-visible {
		outline: none;
	}
	.guide:focus-visible::after {
		box-shadow: inset 0 0 0 2px var(--ring);
	}
	.tool {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-height: 2.75rem;
		border-radius: 0.375rem;
		font-weight: 550;
	}
	.tool:hover {
		text-decoration: underline;
		text-underline-offset: 5px;
	}
	@media (hover: hover) and (pointer: fine) {
		.card:has(.guide):hover .shot :global(img) {
			scale: 1.03;
		}
		.guide:hover {
			text-decoration: underline;
			text-decoration-thickness: 1px;
			text-underline-offset: 5px;
		}
	}
	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 0 1.5rem;
		margin-top: auto;
	}
	/* On a narrow card, look at the picture rather than the panels around it. */
	@media (max-width: 59.99rem) {
		.studio .shot :global(img) {
			transform: translate(-13.5rem, -6.5rem);
		}
	}
	@media (min-width: 44rem) {
		.pair {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@media (min-width: 60rem) {
		.daily {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.studio {
			display: grid;
			grid-template-columns: minmax(18rem, 1fr) 2.3fr;
		}
		.studio .words {
			justify-content: center;
			padding: 2rem 2rem 1.25rem;
		}
		.studio .words h2 {
			font-size: clamp(1.75rem, 2.6vw, 2.25rem);
			line-height: 1.12;
			letter-spacing: -0.03em;
		}
		.studio .links {
			flex-direction: column;
			margin-top: 1rem;
		}
		.studio .shot {
			height: 32rem;
			margin: 2.5rem 0 0;
			border-start-end-radius: 0;
			border-end-start-radius: 0;
			border-end-end-radius: 0;
		}
	}
</style>
