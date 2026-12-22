<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Check from '@lucide/svelte/icons/check';
	import Copy from '@lucide/svelte/icons/copy';
	import Github from '@lucide/svelte/icons/github';
	import { Button } from '@openpost/ui/components/button';
	import { discordCommunityUrl, githubUrl, selfHostingDocsUrl } from '../../_marketing';
	import { createFrameLoop, prefersReducedMotion } from '@openpost/dither/engine';
	import { onMount } from 'svelte';
	import { loadStarCount } from '../GitHubStarPill.svelte';
	import { createStars, drawGalaxy } from './galaxy';

	// The docker run install from apps/docs/content/docs/self-hosting/index.mdx, wrapped narrower.
	// `touch` keeps a pasted command working without the guide's .env step: an empty file
	// leaves the local URL default, and OpenPost generates its secrets on first start.
	const installCommand = [
		'touch .env',
		'docker volume create openpost_data',
		'docker run -d --name openpost \\',
		'  --restart unless-stopped -p 8080:8080 \\',
		'  --mount source=openpost_data,target=/data \\',
		'  --env-file .env \\',
		'  ghcr.io/getopenpost/openpost:latest'
	].join('\n');

	/** Shown until the count arrives. The caption only makes its claim about the real count. */
	const PLACEHOLDER = 1200;
	const CELL = 2;
	let figure: HTMLElement;
	let canvas: HTMLCanvasElement;
	let count = $state<number | null>(null);
	let shown = $state(0);
	let wishing = $state(false);
	let copied = $state(false);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	onMount(() => {
		const context = canvas.getContext('2d');
		if (!context) return;
		let stars = createStars(PLACEHOLDER);
		const view = { time: 0, arrived: 0, lean: [0, 0] as [number, number], wish: 0 };
		const goal: [number, number] = [0, 0];
		const still = prefersReducedMotion();
		if (still) view.arrived = 1;
		const draw = (time: number, delta: number) => {
			view.time = time;
			view.arrived = Math.min(1, view.arrived + delta / 2.6);
			view.wish = wishing
				? Math.min(1, view.wish + delta / 0.9)
				: Math.max(0, view.wish - delta * 4);
			if (still) view.wish = wishing ? 1 : 0;
			const ease = 1 - Math.exp(-delta * 4);
			view.lean = [
				view.lean[0] + (goal[0] - view.lean[0]) * ease,
				view.lean[1] + (goal[1] - view.lean[1]) * ease
			];
			if (count !== null) shown = Math.round(count * view.arrived);
			drawGalaxy(context, stars, view);
		};
		const resized = new ResizeObserver(() => {
			canvas.width = Math.ceil(figure.clientWidth / CELL);
			canvas.height = Math.ceil(figure.clientHeight / CELL);
			drawGalaxy(context, stars, view);
		});
		resized.observe(figure);
		const loop = createFrameLoop(draw, {
			target: canvas,
			fps: 60,
			stillTime: 0,
			rootMargin: '0px 0px -30% 0px'
		});
		const lean = (event: PointerEvent) => {
			if (event.pointerType === 'touch') return;
			goal[0] = (event.clientX / innerWidth) * 2 - 1;
			goal[1] = (event.clientY / innerHeight) * 2 - 1;
		};
		addEventListener('pointermove', lean, { passive: true });
		let gone = false;
		void loadStarCount().then((value) => {
			if (gone || !value) return;
			count = value;
			stars = createStars(value);
			shown = Math.round(value * view.arrived);
			drawGalaxy(context, stars, view);
		});
		return () => {
			gone = true;
			loop.destroy();
			resized.disconnect();
			removeEventListener('pointermove', lean);
		};
	});

	async function copyInstall() {
		try {
			await navigator.clipboard.writeText(installCommand);
		} catch {
			return;
		}
		copied = true;
		clearTimeout(copyTimer);
		copyTimer = setTimeout(() => (copied = false), 2000);
	}
</script>

<section class="open-source" aria-labelledby="open-source-heading">
	<div class="panel dark cream-cta">
		<div class="copy">
			<h2 id="open-source-heading">Open source.<br />Yours to run.</h2>
			<p>We host it for you, or you run the same OpenPost on your own server.</p>
			<div class="actions">
				<Button
					href={githubUrl}
					target="_blank"
					rel="noreferrer"
					size="lg"
					class="marketing-cta"
					onpointerenter={() => (wishing = true)}
					onpointerleave={() => (wishing = false)}
					onfocus={() => (wishing = true)}
					onblur={() => (wishing = false)}
				>
					<Github aria-hidden="true" /> Star on GitHub
				</Button>
				<a
					class="focus-ring marketing-link"
					href={discordCommunityUrl}
					target="_blank"
					rel="noreferrer"
				>
					Join Discord <ArrowUpRight size={16} aria-hidden="true" />
				</a>
			</div>
			<div class="terminal">
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<pre class="focus-ring" aria-label="Install command" tabindex="0"><code
						>{installCommand}</code
					></pre>
				<button type="button" class="copy-command focus-ring" onclick={copyInstall}>
					{#if copied}
						<Check size={16} aria-hidden="true" /> Copied
					{:else}
						<Copy size={16} aria-hidden="true" /> Copy
					{/if}<span class="sr-only"> install command</span>
				</button>
				<span class="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span>
			</div>
			<a class="focus-ring marketing-link" href={selfHostingDocsUrl} data-sveltekit-reload>
				Read the self-hosting guide <ArrowUpRight size={16} aria-hidden="true" />
			</a>
		</div>
		<figure bind:this={figure}>
			<canvas bind:this={canvas} aria-hidden="true"></canvas>
			{#if count}
				<figcaption>
					<strong aria-hidden="true">
						{(wishing ? count + 1 : shown).toLocaleString('en-US')}
					</strong>
					<span class="sr-only">
						{count.toLocaleString('en-US')} GitHub stars, drawn as a galaxy.
					</span>
					<span aria-hidden="true">{wishing ? 'with yours' : 'GitHub stars, one dot each'}</span>
				</figcaption>
			{/if}
		</figure>
	</div>
</section>

<style>
	.open-source {
		padding-inline: var(--landing-inset);
	}
	.panel {
		position: relative;
		isolation: isolate;
		overflow: clip;
		border-radius: var(--landing-radius);
		background: #0a0d17;
		color: #fffaf0;
	}
	.copy {
		display: grid;
		justify-items: start;
		gap: 1.25rem;
		max-width: 33rem;
		padding: clamp(1.5rem, 4vw, 3.5rem);
	}
	h2 {
		font-size: clamp(2.25rem, 4.6vw, 4.25rem);
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.04em;
	}
	p {
		max-width: 34ch;
		font-size: 1.125rem;
		line-height: 1.5;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.5rem;
	}
	.terminal {
		position: relative;
		width: 100%;
		min-width: 0;
		border-radius: 0.75rem;
		background: #1b2032;
	}
	pre {
		overflow-x: auto;
		padding: 1rem 1.125rem;
		border-radius: inherit;
		font-family: 'Geist Mono Variable', monospace;
		font-size: 0.8125rem;
		line-height: 1.7;
	}
	.copy-command {
		position: absolute;
		inset: 0.25rem 0.25rem auto auto;
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-height: 2.75rem;
		padding-inline: 0.75rem;
		border-radius: 0.5rem;
		background: #1b2032;
		font-size: 0.875rem;
		font-weight: 550;
		cursor: pointer;
	}
	.copy-command:hover {
		background: #2b3350;
	}
	figure {
		position: relative;
		height: 24rem;
	}
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		image-rendering: pixelated;
	}
	figcaption {
		position: absolute;
		inset: auto clamp(1.5rem, 4vw, 3.5rem) clamp(1.25rem, 3vw, 2.5rem) auto;
		display: grid;
		justify-items: end;
		font-size: 1rem;
	}
	strong {
		font-size: clamp(2.5rem, 5vw, 4.5rem);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		letter-spacing: -0.045em;
		line-height: 1;
	}
	@media (min-width: 900px) {
		.panel {
			display: grid;
			align-items: center;
			min-height: 44rem;
		}
		.copy {
			padding-inline-start: max(clamp(1.5rem, 4vw, 3.5rem), calc((100% - 78rem) / 2));
		}
		figure {
			position: absolute;
			z-index: -1;
			inset: 0 0 0 38%;
			height: auto;
		}
	}
	@media (scripting: none) {
		figure {
			display: none;
		}
		.panel {
			min-height: 0;
		}
	}
</style>
