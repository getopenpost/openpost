<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Github from '@lucide/svelte/icons/github';
	import { Button } from '@openpost/ui/components/button';
	import { discordCommunityUrl, githubUrl } from '../_marketing';
	import GitHubStarPill from './GitHubStarPill.svelte';
	import PostizSocialLogo from './PostizSocialLogo.svelte';
	import ThemeImage from './ThemeImage.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';
	import Bug from '@lucide/svelte/icons/bug';
	import CircleHelp from '@lucide/svelte/icons/circle-help';
	import Sparkles from '@lucide/svelte/icons/sparkles';

	const discordTopics = [
		{
			icon: CircleHelp,
			title: 'Ask questions.',
			detail: 'Setup, self-hosting, or how a feature works.'
		},
		{ icon: Bug, title: 'Report bugs.', detail: 'Share what broke and follow the fix.' },
		{
			icon: Sparkles,
			title: 'Shape what ships next.',
			detail: 'Suggest features and weigh in on plans.'
		}
	];
</script>

<div class="community" role="region" aria-label="Community">
	<div class="panel discord" data-dither-panel use:ditherSurface use:reveal>
		<div class="head">
			<span class="badge" aria-hidden="true">
				<PostizSocialLogo platform="discord" class="badge-logo" />
			</span>
			<h3>Talk to us on Discord.</h3>
		</div>
		<p>Come say hi. Rodrigo, who builds OpenPost, answers there himself.</p>
		<ul class="topics">
			{#each discordTopics as topic (topic.title)}
				<li>
					<topic.icon class="size-4" aria-hidden="true" />
					<span><strong>{topic.title}</strong> {topic.detail}</span>
				</li>
			{/each}
		</ul>
		<div class="actions">
			<Button href={discordCommunityUrl} target="_blank" rel="noreferrer" size="lg">
				Join the Discord
				<ArrowUpRight class="size-4" aria-hidden="true" />
			</Button>
		</div>
	</div>
	<div class="panel github" use:reveal={{ delay: STAGGER_MS }}>
		<div class="head">
			<span class="badge" aria-hidden="true"><Github class="size-5" /></span>
			<h3>Built in the open.</h3>
			<GitHubStarPill />
		</div>
		<p>
			OpenPost is open source. Star the repository to follow releases and see what is in progress.
		</p>
		<div class="chart">
			<ThemeImage
				lightSrc="/assets/star-history/star-history-light.svg"
				darkSrc="/assets/star-history/star-history-dark.svg"
				alt="OpenPost GitHub star history"
				width={800}
				height={533}
			/>
		</div>
		<div class="actions">
			<Button href={githubUrl} target="_blank" rel="noreferrer" size="lg" variant="outline">
				Star on GitHub
				<ArrowUpRight class="size-4" aria-hidden="true" />
			</Button>
		</div>
	</div>
</div>

<style>
	.community {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		gap: 20px;
		margin-top: 56px;
	}
	.panel {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 16px;
		overflow: hidden;
		border-radius: 14px;
		padding: 32px;
	}
	.panel > :global(*) {
		position: relative;
	}
	.discord {
		background-color: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.github {
		border: 1px solid var(--border);
		background: var(--card);
		color: var(--foreground);
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 12px;
	}
	h3 {
		flex: 1;
		font-size: clamp(22px, 2vw, 28px);
		font-weight: 600;
		line-height: 1.2;
		letter-spacing: -0.02em;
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
	p {
		max-width: 46ch;
		font-size: 16px;
		line-height: 1.6;
	}
	/* The topic rows share the height the star chart gives the GitHub card, so the pair ends level. */
	.topics {
		display: flex;
		flex: 1;
		flex-direction: column;
		margin-top: 8px;
		border-top: 1px solid color-mix(in oklab, currentColor 16%, transparent);
	}
	.topics li {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 12px;
		border-bottom: 1px solid color-mix(in oklab, currentColor 16%, transparent);
		padding-block: 16px;
		font-size: 15px;
		line-height: 1.5;
	}
	.topics li :global(svg) {
		flex-shrink: 0;
	}
	.topics strong {
		font-weight: 600;
	}
	.github p {
		color: var(--muted-foreground);
	}
	.chart {
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--background);
		padding: 8px;
	}
	.chart :global(img) {
		display: block;
		width: 100%;
		height: auto;
	}
	.actions {
		margin-top: auto;
		padding-top: 8px;
	}
	@media (max-width: 760px) {
		.community {
			grid-template-columns: minmax(0, 1fr);
			margin-top: 36px;
		}
		.panel {
			padding: 22px;
		}
	}
</style>
