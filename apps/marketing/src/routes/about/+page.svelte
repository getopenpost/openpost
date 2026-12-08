<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import ProductScreenshot from '../_components/ProductScreenshot.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';
	import { githubUrl, supportMailUrl } from '../_marketing';

	const principles = [
		{
			title: 'Make it yours.',
			text: 'AI can help with a draft. You choose the words, images, and timing. Your business should sound like you.'
		},
		{
			title: 'See what happened.',
			text: 'Know what is drafted, planned, published, or needs attention. When a channel cannot do something, OpenPost should tell you.'
		},
		{
			title: 'Keep your options.',
			text: 'Use OpenPost in the cloud, or run the open-source software on your own server. The source is public.'
		}
	];
</script>

<article class="about marketing-shell">
	<PageHero
		align="center"
		lead="You made something useful. Now people need to hear about it. OpenPost helps you do that without making social media your whole job."
	>
		{#snippet title()}A business to run.<br /><HeroAccent>A story to tell.</HeroAccent>{/snippet}
	</PageHero>
	<section class="about-story" use:reveal>
		<div class="story-copy">
			<h2>Built for the person<br />doing a bit of everything.</h2>
			<p>
				When you run a small business, the product, customers, and content land on the same desk. A
				quick update becomes a writing job, an image to edit, and a video to trim.
			</p>
			<p>
				OpenPost puts that work in one place. Write the post, make the media, plan when to share it,
				and keep it all ready for next time.
			</p>
		</div>
		<aside>
			<h2>Independent.<br />Made in Porto.</h2>
			<p>OpenPost is built and operated by Rodrigo Dias in Porto, Portugal.</p>
			<p>
				It is a small, independent product for people building businesses of their own. Questions
				and feedback reach the person making it.
			</p>
			<a href={supportMailUrl} class="focus-ring">Say hello <ArrowRight size={16} /></a>
		</aside>
	</section>
	<section class="about-values" aria-labelledby="about-values-title">
		<div class="values-layout">
			<div>
				<h2 id="about-values-title" use:reveal>Useful tools. Your decisions.</h2>
				<ul>
					{#each principles as principle, index (principle.title)}
						<li use:reveal={{ delay: index * STAGGER_MS }}>
							<h3>{principle.title}</h3>
							<p>{principle.text}</p>
						</li>
					{/each}
				</ul>
			</div>
			<figure class="values-shot" use:reveal>
				<div class="values-frame">
					<ProductScreenshot
						lightSrc="/assets/screenshots/main-light-1536.webp"
						darkSrc="/assets/screenshots/main-dark-1536.webp"
						alt="The OpenPost composer with a draft post, its media, and the channels it will go to"
						label="OpenPost composer"
					/>
				</div>
				<figcaption>
					Write the post, make the media, and plan when to share it, in one place.
				</figcaption>
			</figure>
		</div>
		<a href={githubUrl} class="focus-ring"
			>Explore the open-source project <ArrowRight size={16} /></a
		>
	</section>
</article>

<style>
	.about {
		padding-bottom: 72px;
	}
	.about-story {
		display: grid;
		gap: 48px;
		padding-block: 32px 72px;
	}
	.about-values {
		padding-block: 72px 0;
	}
	h2 {
		font-size: clamp(30px, 3.5vw, 44px);
		line-height: 1.15;
		font-weight: 550;
		letter-spacing: -0.03em;
	}
	p {
		line-height: 1.8;
		color: var(--muted-foreground);
		margin-top: 20px;
		max-width: 65ch;
	}
	aside {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
		padding: 36px;
		border-radius: 16px;
		align-self: stretch;
	}
	aside p {
		color: inherit;
	}
	aside h2 {
		font-size: 32px;
	}
	a:not(:global([data-slot='button'])) {
		display: inline-flex;
		gap: 8px;
		align-items: center;
		min-height: 44px;
		margin-top: 12px;
		font-size: 14px;
		text-decoration: underline;
		text-underline-offset: 5px;
		border-radius: 4px;
	}
	.about-values {
		border-top: 1px solid var(--border);
	}
	.about-values ul {
		display: grid;
		gap: 16px;
		margin-top: 40px;
	}
	.values-layout {
		display: grid;
		gap: 40px;
	}
	.values-frame {
		padding: clamp(16px, 3vw, 32px);
		border-radius: 16px;
		background: var(--marketing-mint);
	}
	.values-shot figcaption {
		margin-top: 14px;
		font-size: 14px;
		line-height: 1.6;
		color: var(--muted-foreground);
	}
	.about-values li {
		padding: 24px 28px;
		border-radius: 16px;
		background: var(--marketing-section);
	}
	.about-values li p {
		margin-top: 12px;
		line-height: 1.7;
	}
	.about-values > a {
		margin-top: 24px;
	}
	h3 {
		font-size: 23px;
		font-weight: 550;
	}
	@media (min-width: 900px) {
		.about-story {
			grid-template-columns: 1.2fr 0.8fr;
			gap: 96px;
			align-items: center;
		}
		.values-layout {
			grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
			gap: 64px;
			align-items: end;
		}
	}
</style>
