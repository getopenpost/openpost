<script lang="ts">
	import { untrack } from 'svelte';
	import { ditherSurface } from '@openpost/dither';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import Github from '@lucide/svelte/icons/github';
	import FilePenLine from '@lucide/svelte/icons/file-pen-line';
	import Check from '@lucide/svelte/icons/check';
	import ThemeImage from './ThemeImage.svelte';
	import AnalyticsSample from './landing/AnalyticsSample.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';
	const detailScreenshotSizes = '(max-width: 760px) calc(100vw - 64px), 50vw';
	const ideaSteps = [
		{ title: 'Find your idea', text: 'Start from a brief or a blank page.' },
		{ title: 'Choose a direction', text: 'Compare five ways to tell the story.' },
		{ title: 'Make each channel fit', text: 'Review the drafts, then make them yours.' }
	];
	const STEP_MS = 2400;
	let stepList: HTMLOListElement | undefined = $state();
	let stepsVisible = $state(false);
	let stepsHovered = $state(false);
	let activeStep = $state(-1);

	// Explains the order of the steps: the highlight walks through them while the panel is on screen.
	$effect(() => {
		if (!stepList || typeof IntersectionObserver === 'undefined') return;
		const observer = new IntersectionObserver(([entry]) => (stepsVisible = entry.isIntersecting), {
			threshold: 0.4
		});
		observer.observe(stepList);
		return () => observer.disconnect();
	});
	$effect(() => {
		if (!stepsVisible || stepsHovered) return;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		untrack(() => {
			if (activeStep < 0) activeStep = 0;
		});
		const timer = window.setInterval(
			() => (activeStep = (activeStep + 1) % ideaSteps.length),
			STEP_MS
		);
		return () => window.clearInterval(timer);
	});

	const tileTones = ['mint', 'blue', 'lilac'] as const;
	type Feature = {
		title: string;
		icon: string;
		text: string;
		href: string;
		link: string;
		/** A real product screenshot, cropped in CSS. Features without one show their artwork. */
		screenshot?: { light: string; dark: string; alt: string; crop?: string };
	};
	const features: Feature[] = [
		{
			title: 'Your media library',
			icon: '/assets/brand/features/media.svg',
			text: 'Brand assets, templates, and fonts in one place, with tags, collections, and AI alt text.',
			href: 'https://openpo.st/docs/guides/media-library',
			link: 'Organize your media',
			screenshot: {
				light: '/assets/screenshots/media-light.webp',
				dark: '/assets/screenshots/media-dark.webp',
				alt: 'OpenPost media library with a grid of saved images'
			}
		},
		{
			title: 'Grow your network',
			icon: '/assets/brand/features/grow.svg',
			text: 'Find people to follow on Bluesky and Mastodon, with mutual connections shown.',
			href: 'https://openpo.st/docs/guides/find-people',
			link: 'Explore Grow'
		},
		{
			title: 'Auto repost',
			icon: '/assets/brand/features/repost.svg',
			text: 'Give a post another turn, with delays, engagement gates, and per-post overrides.',
			href: 'https://openpo.st/docs/workflows/runs#reposts',
			link: 'Set repost rules'
		},
		{
			title: 'Inbox and DMs',
			icon: '/assets/brand/features/inbox.svg',
			text: 'Reply to comments and messages from supported connected accounts.',
			href: 'https://openpo.st/docs/guides/inbox',
			link: 'See inbox support'
		},
		{
			title: 'Connect your tools',
			icon: '/assets/brand/features/automation.svg',
			text: 'Use the TypeScript SDK, the CLI, your AI assistant, or an n8n workflow.',
			href: 'https://openpo.st/docs/automate',
			link: 'Connect your tools'
		},
		{
			title: 'Teams and security',
			icon: '/assets/brand/features/workspaces.svg',
			text: 'Separate workspaces and roles, passkeys, two-factor sign-in, and active sessions.',
			href: 'https://openpo.st/docs/guides/workspaces',
			link: 'Explore account security',
			screenshot: {
				light: '/assets/screenshots/team-light.webp',
				dark: '/assets/screenshots/team-dark.webp',
				alt: 'OpenPost workspace members with Admin, Editor, Client and Viewer roles',
				// Zoom into the members list: names, emails and role pickers.
				crop: '--crop-top: -86%; --crop-left: -80%; --crop-width: 200%'
			}
		}
	];
</script>

<section
	id="features"
	class="product-features marketing-shell section-pad"
	aria-labelledby="features-title"
>
	<div class="section-head" use:reveal>
		<h2 id="features-title" class="section-heading">
			From the first idea<br />to the next conversation.
		</h2>
		<p>Write, schedule, publish, and follow up.<br />Keep it all in one workspace.</p>
	</div>
	<article class="schedule feature-panel" use:reveal>
		<div class="copy">
			<h3 class="feature-heading">
				<img
					src="/assets/brand/features/calendar.svg"
					alt=""
					width="44"
					height="44"
					loading="lazy"
				/><span>A posting rhythm<br />you can keep.</span>
			</h3>
			<p>
				Plan the week in your calendar, use your next free slot, and get a reminder when the queue
				runs low.
			</p>
			<a class="focus-ring" href="https://openpo.st/docs/guides/scheduling" data-sveltekit-reload
				>Plan your publishing <ArrowUpRight size={17} /></a
			>
		</div>
		<div class="visual mint">
			<ThemeImage
				lightSrc="/assets/screenshots/calendar-detail-light.webp"
				darkSrc="/assets/screenshots/calendar-detail-dark.webp"
				lightSrcset="/assets/screenshots/calendar-detail-light-768.webp 768w, /assets/screenshots/calendar-detail-light-1536.webp 1536w, /assets/screenshots/calendar-detail-light.webp 2256w"
				darkSrcset="/assets/screenshots/calendar-detail-dark-768.webp 768w, /assets/screenshots/calendar-detail-dark-1536.webp 1536w, /assets/screenshots/calendar-detail-dark.webp 2256w"
				sizes={detailScreenshotSizes}
				alt="OpenPost calendar showing scheduled posts across channels"
				width={2256}
				height={1612}
				loading="lazy"
			/>
		</div>
	</article>
	<div class="feature-pair">
		<article data-dither-panel use:ditherSurface use:reveal class="feature-panel ai">
			<div class="copy">
				<h3 class="feature-heading">
					<img
						src="/assets/brand/features/ideas.svg"
						alt=""
						width="44"
						height="44"
						loading="lazy"
					/><span>Start with an idea.<br />Or find one with Ideate.</span>
				</h3>
				<p>
					Explore ideas, choose an account group with Social Sets, and review a draft for every
					channel.
				</p>
				<a class="focus-ring" href="https://openpo.st/docs/guides/ideas" data-sveltekit-reload
					>Explore AI writing <ArrowUpRight size={17} /></a
				>
			</div>
			<ol
				class="idea-steps"
				aria-label="Build with AI"
				bind:this={stepList}
				onpointerenter={() => (stepsHovered = true)}
				onpointerleave={() => (stepsHovered = false)}
			>
				{#each ideaSteps as step, index (step.title)}
					<li
						class:active={index === activeStep}
						use:reveal={{ delay: 120 + index * 80, kind: 'fade' }}
					>
						<span>0{index + 1}</span>
						<div><strong>{step.title}</strong><small>{step.text}</small></div>
					</li>
				{/each}
			</ol>
		</article>
		<article
			data-dither-panel
			use:ditherSurface
			use:reveal={{ delay: STAGGER_MS }}
			class="feature-panel memes"
		>
			<div class="copy">
				<h3 class="feature-heading">
					<img
						src="/assets/brand/features/memes.svg"
						alt=""
						width="44"
						height="44"
						loading="lazy"
					/><span>Sometimes a meme<br />says it better.</span>
				</h3>
				<p>
					Pick a template, write the captions, swap in your images, then save to Media or attach it
					to a post.
				</p>
				<a
					class="focus-ring"
					href="https://openpo.st/docs/guides/media-library#add-media-to-a-post"
					data-sveltekit-reload>Make a meme <ArrowUpRight size={17} /></a
				>
			</div>
			<div class="visual lilac">
				<ThemeImage
					lightSrc="/assets/screenshots/meme-creator-detail-light.webp"
					darkSrc="/assets/screenshots/meme-creator-detail-dark.webp"
					lightSrcset="/assets/screenshots/meme-creator-detail-light-768.webp 768w, /assets/screenshots/meme-creator-detail-light-1536.webp 1536w, /assets/screenshots/meme-creator-detail-light.webp 2764w"
					darkSrcset="/assets/screenshots/meme-creator-detail-dark-768.webp 768w, /assets/screenshots/meme-creator-detail-dark-1536.webp 1536w, /assets/screenshots/meme-creator-detail-dark.webp 2764w"
					sizes={detailScreenshotSizes}
					alt="OpenPost meme creator with editable captions and a rendered Drakeposting preview"
					width={2764}
					height={1920}
					loading="lazy"
				/>
			</div>
		</article>
	</div>
	<article class="analytics feature-panel" use:reveal>
		<div class="copy">
			<h3 class="feature-heading">
				<img
					src="/assets/brand/features/analytics.svg"
					alt=""
					width="44"
					height="44"
					loading="lazy"
				/><span>See what people respond to.</span>
			</h3>
			<p>
				Follow views, reach, and engagement from your connected platforms, then repurpose a post
				into a fresh draft.
			</p>
			<a class="focus-ring" href="https://openpo.st/docs/guides/analytics" data-sveltekit-reload
				>Explore analytics <ArrowUpRight size={17} /></a
			>
		</div>
		<div class="visual blue">
			<AnalyticsSample />
		</div>
	</article>
	<article class="workflows feature-panel" use:reveal>
		<div class="copy">
			<h3 class="feature-heading">
				<img
					src="/assets/brand/features/workflows.svg"
					alt=""
					width="44"
					height="44"
					loading="lazy"
				/>
				<span>Turn updates into posts<br />with Workflows.</span>
			</h3>
			<p>
				Turn a GitHub release, an RSS feed, or a schedule into drafts, with AI, conditions, and a
				review step.
			</p>
			<a class="focus-ring" href="https://openpo.st/docs/workflows" data-sveltekit-reload
				>Build your first workflow <ArrowUpRight size={17} /></a
			>
		</div>
		<div class="visual mint workflow-visual">
			<div class="workflow-graph">
				<ThemeImage
					lightSrc="/assets/screenshots/workflows-detail-light.webp"
					darkSrc="/assets/screenshots/workflows-detail-dark.webp"
					alt="GitHub release connects to Create draft, then Review post in the workflow canvas"
					width={1888}
					height={408}
					loading="lazy"
				/>
			</div>
			<ol class="workflow-summary" aria-label="Example workflow">
				<li><Github size={20} aria-hidden="true" /><span>GitHub release</span></li>
				<li>
					<ArrowDown size={16} aria-hidden="true" /><FilePenLine
						size={20}
						aria-hidden="true"
					/><span>Create draft</span>
				</li>
				<li>
					<ArrowDown size={16} aria-hidden="true" /><Check size={20} aria-hidden="true" /><span
						>Review post</span
					>
				</li>
			</ol>
		</div>
	</article>
	<div class="more-features">
		{#each features as feature, index (feature.title)}
			<article
				class="feature-card"
				data-dither-panel
				use:ditherSurface={{ interactive: true }}
				use:reveal={{ delay: (index % 3) * STAGGER_MS }}
			>
				<div
					class={['tile', tileTones[index % tileTones.length]]}
					data-dither-panel
					use:ditherSurface
				>
					{#if feature.screenshot}
						<div class="tile-window" style={feature.screenshot.crop}>
							<ThemeImage
								lightSrc={feature.screenshot.light}
								darkSrc={feature.screenshot.dark}
								alt={feature.screenshot.alt}
								width={2880}
								height={1920}
								loading="lazy"
							/>
						</div>
					{:else}
						<img class="tile-art" src={feature.icon} alt="" width="96" height="96" loading="lazy" />
					{/if}
				</div>
				<h3>{feature.title}</h3>
				<p>{feature.text}</p>
				<a class="focus-ring" href={feature.href} data-sveltekit-reload
					>{feature.link} <ArrowUpRight size={16} /></a
				>
			</article>
		{/each}
	</div>
</section>

<style>
	.product-features {
		scroll-margin-top: 4rem;
	}
	.section-head {
		display: flex;
		align-items: end;
		justify-content: space-between;
		gap: 32px;
		margin-bottom: 36px;
	}
	h3 {
		font-size: clamp(25px, 2.5vw, 34px);
		font-weight: 550;
		line-height: 1.18;
		letter-spacing: -0.025em;
	}
	p {
		color: var(--muted-foreground);
		font-size: 16px;
		line-height: 1.65;
		max-width: 52ch;
	}
	.copy p {
		margin-top: 16px;
	}
	.feature-heading {
		display: flex;
		align-items: center;
		gap: 14px;
	}
	.feature-heading img {
		flex: none;
	}
	.feature-heading span {
		min-width: 0;
	}
	.feature-panel {
		overflow: hidden;
		border-radius: 16px;
		background: var(--card);
	}
	.copy {
		padding: 32px;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		font-size: 14px;
		text-decoration: underline;
		text-underline-offset: 5px;
		border-radius: 4px;
		margin-top: 12px;
	}
	.schedule,
	.analytics,
	.workflows {
		display: grid;
		grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
		align-items: center;
		gap: 12px;
	}
	.workflows {
		margin-top: 24px;
	}
	.workflow-summary {
		display: none;
	}
	.visual {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: clamp(20px, 3vw, 40px);
		margin: 12px;
		border-radius: 12px;
	}
	.visual :global(img) {
		display: block;
		width: 100%;
		height: auto;
		border-radius: 8px;
	}
	.mint {
		background: var(--marketing-mint);
	}
	.lilac {
		background: var(--marketing-lilac);
	}
	.blue {
		background: var(--marketing-blue);
	}
	.feature-pair {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 24px;
		margin-block: 24px;
	}
	.feature-pair article {
		display: flex;
		flex-direction: column;
	}
	.memes .visual {
		margin-top: auto;
	}
	.idea-steps {
		list-style: none;
		display: grid;
		gap: 12px;
		margin: 32px 32px 32px;
		padding: 16px 0 0;
	}
	.idea-steps li {
		display: flex;
		align-items: center;
		gap: 18px;
		padding: 18px;
		background: var(--marketing-lilac);
		border-radius: 10px;
	}
	.idea-steps li > span {
		font-size: 12px;
		color: var(--foreground);
		font-variant-numeric: tabular-nums;
	}
	.idea-steps strong {
		display: block;
		font-size: 15px;
		font-weight: 550;
	}
	.idea-steps small {
		display: block;
		font-size: 13px;
		line-height: 1.5;
		margin-top: 3px;
		color: var(--foreground);
	}
	.idea-steps li {
		position: relative;
	}
	.idea-steps li::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		box-shadow: inset 0 0 0 1.5px var(--marketing-lilac-ink, var(--foreground));
		opacity: 0;
		transition: opacity var(--theme-duration-slow, 240ms) var(--marketing-ease-out);
		pointer-events: none;
	}
	.idea-steps li.active::after {
		opacity: 1;
	}
	.more-features {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 16px;
		margin-top: 48px;
	}
	.feature-card {
		--dither-enabled: 1;
		display: flex;
		flex-direction: column;
		align-items: start;
		padding: 24px;
		border: 1px solid var(--border);
		border-radius: 14px;
		background: var(--card);
	}
	.feature-card::before {
		opacity: 0;
		transition: opacity var(--theme-duration-slow, 240ms) var(--marketing-ease-out);
	}
	@media (hover: hover) and (pointer: fine) {
		.feature-card:hover::before {
			opacity: 0.1;
		}
	}
	.feature-card:focus-within::before {
		opacity: 0.1;
	}
	/* A tinted, dithered tile on top of each card: a tight product crop, or the feature's artwork. */
	.tile {
		position: relative;
		width: 100%;
		aspect-ratio: 16 / 9;
		overflow: hidden;
		border-radius: 10px;
	}
	.tile.mint {
		background-color: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.tile.blue {
		background-color: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.tile.lilac {
		background-color: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.tile-art {
		position: absolute;
		inset: 0;
		width: 96px;
		height: 96px;
		margin: auto;
	}
	.tile-window {
		position: absolute;
		inset: 16px 0 0 16px;
		overflow: hidden;
		border: 1px solid color-mix(in oklab, currentColor 18%, transparent);
		border-right: 0;
		border-bottom: 0;
		border-top-left-radius: 8px;
		background: var(--background);
	}
	/* Default crop zooms into the media grid; a screenshot can set its own --crop-* values. */
	.tile-window :global(img) {
		position: absolute;
		top: var(--crop-top, -27%);
		left: var(--crop-left, -44%);
		width: var(--crop-width, 190%);
		max-width: none;
		height: auto;
	}
	.feature-card h3 {
		margin-top: 20px;
		font-size: 19px;
	}
	.feature-card p {
		flex: 1;
		margin-top: 8px;
		font-size: 14px;
		line-height: 1.55;
	}
	.feature-card a {
		margin-top: 8px;
	}
	@media (max-width: 960px) {
		.more-features {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@media (max-width: 760px) {
		.workflow-graph {
			display: none;
		}
		.workflow-summary {
			display: grid;
			width: 100%;
			gap: 28px;
			margin: 0;
			padding: 0;
			list-style: none;
		}
		.workflow-summary li {
			position: relative;
			display: flex;
			align-items: center;
			gap: 12px;
			padding: 16px;
			border-radius: 10px;
			background: var(--card);
			color: var(--foreground);
			font-size: 14px;
		}
		.workflow-summary :global(.lucide-arrow-down) {
			position: absolute;
			top: -22px;
			left: 18px;
		}
		.section-head {
			display: grid;
			gap: 20px;
		}
		.schedule,
		.analytics,
		.workflows,
		.feature-pair {
			grid-template-columns: minmax(0, 1fr);
		}
		.copy {
			padding: 24px;
		}
		.visual {
			padding: 20px;
		}
		.idea-steps {
			margin: 0 24px 24px;
		}
	}
	@media (max-width: 480px) {
		.more-features {
			grid-template-columns: minmax(0, 1fr);
			gap: 12px;
		}
		.feature-card {
			padding: 16px;
		}
		.tile {
			aspect-ratio: 2 / 1;
		}
		.tile-art {
			width: 72px;
			height: 72px;
		}
		.feature-card h3 {
			margin-top: 16px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.idea-steps li::after,
		.feature-card::before {
			transition-duration: 0ms;
		}
	}
</style>
