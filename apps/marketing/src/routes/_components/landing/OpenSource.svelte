<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Github from '@lucide/svelte/icons/github';
	import { Button } from '@openpost/ui/components/button';
	import { discordCommunityUrl, githubUrl, selfHostingDocsUrl } from '../../_marketing';
	import { reveal } from '../motion/reveal';
</script>

<section class="open-source" aria-labelledby="open-source-title">
	<div class="panel dark">
		<div class="copy" use:reveal>
			<h2 id="open-source-title" class="landing-title">
				Open source, if you ever want to run it yourself
			</h2>
			<p>Let us host it today and move to your own server whenever you like.</p>
			<div class="actions">
				<Button href={githubUrl} target="_blank" rel="noreferrer" size="lg" class="marketing-cta">
					<Github aria-hidden="true" /> Star on GitHub
				</Button>
				<a class="focus-ring marketing-link" href={selfHostingDocsUrl}>Self-hosting guide</a>
				<a
					class="focus-ring marketing-link"
					href={discordCommunityUrl}
					target="_blank"
					rel="noreferrer">Join Discord <ArrowUpRight size={16} aria-hidden="true" /></a
				>
			</div>
		</div>
		<img
			class="coast"
			src="/assets/marketing/coast-engraving.webp"
			srcset="/assets/marketing/coast-engraving-1344.webp 1344w, /assets/marketing/coast-engraving.webp 2688w"
			sizes="100vw"
			alt=""
			width="2688"
			height="1512"
			loading="lazy"
		/>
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
		background: #0c0c0a;
		color: #fff6ea;
	}
	.coast {
		display: block;
		width: 150%;
		max-width: none;
		height: auto;
		/* The sky above the cliffs is empty, so the words can use it. */
		margin-top: -22%;
		mix-blend-mode: lighten;
	}
	.copy {
		position: relative;
		z-index: 1;
		padding: clamp(3rem, 12vw, 4.5rem) 1.5rem 0;
	}
	p {
		max-width: 34ch;
		margin-top: 1rem;
		font-size: clamp(1.0625rem, 1.3vw, 1.1875rem);
		line-height: 1.55;
		color: #cfc4b8;
		text-wrap: pretty;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.5rem;
		margin-top: 1.75rem;
	}
	.actions :global(.marketing-link) {
		text-decoration-color: rgb(255 246 234 / 35%);
	}
	@media (min-width: 60rem) {
		.panel {
			aspect-ratio: 1.82;
		}
		.coast {
			position: absolute;
			z-index: -1;
			inset: auto 0 0;
			width: 100%;
			margin: 0;
		}
		/* The cliffs fall away to the right, which leaves that sky for the words. */
		.copy {
			position: absolute;
			inset: clamp(3rem, 5.5vw, 6rem) clamp(2rem, 6vw, 6rem) auto auto;
			width: min(46%, 38rem);
			padding: 0;
		}
	}
</style>
