<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Check from '@lucide/svelte/icons/check';
	import Copy from '@lucide/svelte/icons/copy';
	import { Button } from '@openpost/ui/components/button';
	import {
		discordCommunityUrl,
		githubUrl,
		selfHostedDeploymentSummary,
		selfHostingDocsUrl
	} from '../../_marketing';
	import GitHubStarPill from '../GitHubStarPill.svelte';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';
	import ThemeImage from '../ThemeImage.svelte';
	import { reveal, STAGGER_MS } from '../motion/reveal';

	// The docker run install from apps/docs/content/docs/self-hosting/index.mdx, wrapped narrower.
	const installCommand = [
		'docker volume create openpost_data',
		'docker run -d --name openpost \\',
		'  --restart unless-stopped -p 8080:8080 \\',
		'  --mount source=openpost_data,target=/data \\',
		'  --env-file .env \\',
		'  ghcr.io/getopenpost/openpost:latest'
	].join('\n');

	const discordTopics = ['Setup and self-hosting help', 'Bug reports', 'Feature ideas'];

	/** On narrow screens the chart scrolls sideways; start at the latest months. */
	function scrollToLatest(node: HTMLElement) {
		node.scrollLeft = node.scrollWidth;
	}

	let copied = $state(false);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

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

<section class="marketing-shell section-pad open-source" aria-labelledby="open-source-heading">
	<div class="section-head" use:reveal>
		<h2 id="open-source-heading" class="section-heading">Built in the open</h2>
		<p class="section-lead">
			OpenPost is open source. Read the code, run it on your own server, and talk to the person who
			builds it.
		</p>
	</div>

	<div class="grid">
		<article class="panel stars" aria-labelledby="open-source-stars" use:reveal>
			<div class="stars-head">
				<div>
					<h3 id="open-source-stars">The code is public</h3>
					<p>Every line is on GitHub under AGPL-3.0. Star it to follow releases.</p>
				</div>
				<div class="star-control">
					<GitHubStarPill label="Star on GitHub" />
				</div>
			</div>
			<figure class="chart">
				<!-- Both scroll sideways on narrow screens, so they take focus for keyboard scrolling. -->
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					class="chart-scroll focus-ring"
					role="group"
					aria-label="Star history chart"
					tabindex="0"
					use:scrollToLatest
				>
					<ThemeImage
						lightSrc="/assets/star-history/star-history-light.svg"
						darkSrc="/assets/star-history/star-history-dark.svg"
						alt="OpenPost GitHub star history"
						width={800}
						height={533}
					/>
				</div>
				<figcaption>GitHub stars over time</figcaption>
			</figure>
			<a class="focus-ring marketing-link" href={githubUrl} target="_blank" rel="noreferrer">
				Read the source on GitHub <ArrowUpRight class="size-4" aria-hidden="true" />
			</a>
		</article>

		<div class="side">
			<article
				class="panel self-host"
				aria-labelledby="open-source-self-host"
				data-dither-panel
				use:ditherSurface
				use:reveal={{ delay: STAGGER_MS }}
			>
				<h3 id="open-source-self-host">
					Run it yourself for {selfHostedDeploymentSummary.softwareFee}
				</h3>
				<p>
					Self-hosting has no software fee. You pay for your infrastructure and provider API use.
				</p>
				<div class="terminal">
					<div class="terminal-bar">
						<span>Terminal</span>
						<button type="button" class="copy focus-ring" onclick={copyInstall}>
							{#if copied}
								<Check class="size-4" aria-hidden="true" /> Copied
							{:else}
								<Copy class="size-4" aria-hidden="true" /> Copy
							{/if}
							<span class="sr-only"> install command</span>
						</button>
					</div>
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<pre class="focus-ring" aria-label="Install command" tabindex="0"><code
							>{installCommand}</code
						></pre>
					<span class="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span>
				</div>
				<p class="note">Create the <code>.env</code> file first, as the guide shows.</p>
				<a class="focus-ring marketing-link" href={selfHostingDocsUrl} data-sveltekit-reload>
					Read the self-hosting guide <ArrowUpRight class="size-4" aria-hidden="true" />
				</a>
			</article>

			<article
				class="panel discord"
				aria-labelledby="open-source-discord"
				data-dither-panel
				use:ditherSurface
				use:reveal={{ delay: STAGGER_MS * 2 }}
			>
				<div class="discord-head">
					<span class="badge" aria-hidden="true">
						<PostizSocialLogo platform="discord" class="badge-logo" />
					</span>
					<h3 id="open-source-discord">Talk to us on Discord</h3>
				</div>
				<p>Rodrigo, who builds OpenPost, answers there himself.</p>
				<ul class="chips" aria-label="What people do there">
					{#each discordTopics as topic (topic)}
						<li>{topic}</li>
					{/each}
				</ul>
				<div>
					<Button
						href={discordCommunityUrl}
						target="_blank"
						rel="noreferrer"
						size="lg"
						class="marketing-cta"
					>
						Join the Discord
						<ArrowUpRight class="size-4" aria-hidden="true" />
					</Button>
				</div>
			</article>
		</div>
	</div>
</section>

<style>
	.grid {
		display: grid;
		grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
		gap: 32px;
		align-items: stretch;
	}
	.side {
		display: grid;
		gap: 32px;
		align-content: stretch;
	}
	.panel {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 16px;
		min-width: 0;
		overflow: hidden;
		border-radius: 1.25rem;
		padding: 32px;
	}
	.panel > :global(*) {
		position: relative;
	}
	h3 {
		font-size: clamp(1.375rem, 2vw, 1.75rem);
		font-weight: 600;
		line-height: 1.2;
		letter-spacing: -0.02em;
	}
	.panel p {
		max-width: 46ch;
		font-size: 1rem;
		line-height: 1.6;
	}

	.stars {
		border: 1px solid var(--border);
		background: var(--card);
		color: var(--foreground);
		gap: 24px;
	}
	.stars-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
		width: 100%;
	}
	.stars-head p {
		margin-top: 8px;
		color: var(--muted-foreground);
	}
	/* The pill, oversized into a Star | count control. Its count arrives after the live fetch. */
	.star-control :global(a) {
		min-height: 3.5rem;
		gap: 0.625rem;
		border-radius: 0.75rem;
		border-color: color-mix(in oklch, var(--foreground) 22%, transparent);
		background: var(--background);
		padding-inline: 1.125rem 0.5rem;
		font-size: 1rem;
		font-weight: 600;
		white-space: nowrap;
	}
	.star-control :global(a > svg) {
		width: 1.25rem;
		height: 1.25rem;
	}
	.star-control :global(.star-count) {
		margin-left: 0.25rem;
		border-radius: 0.5rem;
		padding: 0.25rem 0.75rem;
		font-size: 1.5rem;
		font-weight: 650;
		letter-spacing: -0.02em;
		line-height: 1.2;
	}
	@media (hover: hover) and (pointer: fine) {
		.star-control :global(a) {
			transition: border-color var(--theme-duration-normal) var(--marketing-ease-out);
		}
		.star-control :global(a:hover) {
			border-color: var(--foreground);
		}
	}
	.star-control :global(a:active) {
		transform: scale(0.97);
	}
	.chart {
		width: 100%;
		margin: 0;
		border: 1px solid var(--border);
		border-radius: 0.875rem;
		background: var(--background);
		padding: 12px 12px 8px;
	}
	.chart :global(img) {
		display: block;
		width: 100%;
		height: auto;
	}
	figcaption {
		padding: 6px 4px 0;
		font-size: 0.8125rem;
		color: var(--muted-foreground);
	}
	.stars {
		justify-content: space-between;
	}
	.chart-scroll {
		overflow-x: auto;
		overscroll-behavior-x: contain;
	}

	.self-host {
		background-color: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.terminal {
		width: 100%;
		overflow: hidden;
		border-radius: 0.75rem;
		background: var(--foreground);
		color: var(--background);
	}
	:global(.dark) .terminal {
		border: 1px solid var(--border);
		background: var(--background);
		color: var(--foreground);
	}
	.terminal-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		border-bottom: 1px solid color-mix(in oklch, currentColor 18%, transparent);
		padding: 4px 6px 4px 16px;
		font-size: 0.8125rem;
		opacity: 0.92;
	}
	.copy {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 2.25rem;
		border-radius: 0.5rem;
		padding-inline: 10px;
		font-size: 0.8125rem;
		font-weight: 550;
		color: inherit;
		transition: transform var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.copy:active {
		transform: scale(0.97);
	}
	@media (hover: hover) and (pointer: fine) {
		.copy:hover {
			background: color-mix(in oklch, currentColor 12%, transparent);
		}
	}
	@media (pointer: coarse) {
		.copy {
			min-height: 2.75rem;
		}
	}
	pre {
		overflow-x: auto;
		margin: 0;
		padding: 16px;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.8125rem;
		line-height: 1.7;
	}
	.note {
		font-size: 0.875rem;
	}
	.note code {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.875em;
	}

	.discord {
		background-color: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.discord-head {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.badge {
		display: inline-grid;
		flex-shrink: 0;
		place-items: center;
		width: 40px;
		height: 40px;
		border-radius: 10px;
		background: color-mix(in oklab, currentColor 10%, transparent);
	}
	.badge :global(.badge-logo) {
		width: 20px;
		height: 20px;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.chips li {
		border: 1px solid color-mix(in oklab, currentColor 22%, transparent);
		border-radius: 999px;
		padding: 6px 12px;
		font-size: 0.875rem;
		font-weight: 550;
	}

	@media (max-width: 960px) {
		.grid {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (max-width: 640px) {
		.grid,
		.side {
			gap: 20px;
		}
		.panel {
			padding: 22px 18px;
		}
		.star-control,
		.star-control :global(a) {
			width: 100%;
		}
		.star-control :global(a) {
			justify-content: center;
		}
		.chart-scroll :global(img) {
			width: 600px;
			max-width: none;
		}
		pre {
			padding: 14px 12px;
			font-size: 0.75rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.copy,
		.star-control :global(a) {
			transition: none;
		}
		.copy:active,
		.star-control :global(a:active) {
			transform: none;
		}
	}
</style>
