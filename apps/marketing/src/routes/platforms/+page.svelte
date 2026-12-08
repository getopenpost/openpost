<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import PlatformGlyph from '../_components/PlatformGlyph.svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import { Button } from '@openpost/ui/components/button';
	import { managedSignupUrl, managedTrialNote, platforms } from '../_marketing';
	import PlatformPreview from './_components/PlatformPreview.svelte';
	import { getChannelStory } from './_stories';
	const channels = platforms.flatMap((platform) => {
		const story = getChannelStory(platform.slug);
		return story ? [{ ...platform, story }] : [];
	});
	// One example post, previewed on three channels with the same preview the channel pages use.
	const sharedPost = channels.find((channel) => channel.slug === 'instagram')?.story;
	const examples = sharedPost
		? channels
				.filter((channel) => ['instagram', 'linkedin', 'facebook'].includes(channel.slug))
				.map((channel) => ({
					platform: channel,
					story: { ...channel.story, example: sharedPost.example, preview: sharedPost.preview }
				}))
		: [];
</script>

<section class="channels marketing-shell">
	<PageHero
		align="center"
		lead="A product demo for TikTok. A lesson for LinkedIn. A new arrival for Instagram. Give each channel its own version, and keep the work together."
	>
		{#snippet title()}Your business.<br /><HeroAccent>Your channels.</HeroAccent>{/snippet}
	</PageHero>
	{#if examples.length}
		<figure class="example-strip" data-agent-exclude aria-labelledby="example-strip-title">
			<p id="example-strip-title" class="example-label">One post. Three versions.</p>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<ul class="focus-ring" tabindex="0" aria-label="Example post on three channels">
				{#each examples as example, index (example.platform.slug)}
					<li use:reveal={{ delay: index * STAGGER_MS }}>
						<p class="example-channel">
							<PlatformGlyph platform={example.platform.short} class="size-5" />
							{example.platform.name}
						</p>
						<PlatformPreview platform={example.platform} story={example.story} />
					</li>
				{/each}
			</ul>
			<figcaption>Example post. Yours starts with your business.</figcaption>
		</figure>
	{/if}
	<ul class="channel-grid">
		{#each channels as platform, index (platform.slug)}
			<li use:reveal={{ delay: (index % 4) * STAGGER_MS }}>
				<a
					href={`/platforms/${platform.slug}`}
					class="channel focus-ring"
					class:mint={index % 3 === 0}
					class:lilac={index % 3 === 1}
					class:blue={index % 3 === 2}
				>
					<span class="channel-heading">
						<PlatformGlyph platform={platform.short} class="size-8" />
						<ArrowUpRight size={20} aria-hidden="true" />
					</span>
					<h2>{platform.name}</h2>
					<p>{platform.tag}</p>
				</a>
			</li>
		{/each}
	</ul>
	<aside class="next-step" use:reveal>
		<div>
			<h2>Check your channels before you commit.</h2>
			<p>
				OpenPost Cloud posting has not completed its final live checks yet. Each channel page
				explains the current availability and account requirements.
			</p>
			<a href="/contact" class="focus-ring">Ask about your accounts <ArrowUpRight size={16} /></a>
		</div>
		<div class="trial">
			<Button href={managedSignupUrl} size="lg"
				>Start your free trial <ArrowRight data-icon="inline-end" /></Button
			>
			<p class="trial-note">{managedTrialNote}</p>
		</div>
	</aside>
</section>

<style>
	.channels {
		padding-bottom: 72px;
	}
	.channel-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 12px;
	}
	.channel-grid li {
		min-width: 0;
	}
	.channel {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-width: 0;
		padding: 20px;
		border-radius: 16px;
		transition: transform var(--theme-duration-slow, 240ms) var(--marketing-ease-out);
	}
	.channel:active {
		transform: scale(0.97);
		transition-duration: var(--theme-duration-normal, 160ms);
	}
	@media (hover: hover) and (pointer: fine) {
		.channel:hover {
			transform: translateY(-4px);
		}
	}
	.channel-heading {
		display: flex;
		min-height: 40px;
		align-items: center;
		justify-content: space-between;
	}
	.channel h2 {
		margin-top: 28px;
		font-size: 22px;
		line-height: 1.2;
		font-weight: 550;
		letter-spacing: -0.02em;
		overflow-wrap: anywhere;
	}
	.channel p {
		margin-top: 6px;
		font-size: 14px;
		line-height: 1.5;
	}
	.mint {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.lilac {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.blue {
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.example-strip {
		margin-bottom: 48px;
		padding: clamp(20px, 4vw, 40px);
		border-radius: 16px;
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.example-label {
		margin-bottom: 24px;
		font-size: 26px;
		line-height: 1.2;
		font-weight: 550;
		letter-spacing: -0.025em;
	}
	.example-strip ul {
		display: grid;
		gap: 16px;
		align-items: start;
	}
	.example-strip li {
		min-width: 0;
	}
	@media (max-width: 767px) {
		/* Swipe between the three versions instead of stacking three tall previews. */
		.example-strip ul {
			grid-auto-flow: column;
			grid-auto-columns: 85%;
			position: relative;
			overflow-x: auto;
			overscroll-behavior-x: contain;
			scroll-snap-type: x mandatory;
			scrollbar-width: none;
		}
		.example-strip li {
			scroll-snap-align: start;
		}
	}
	.example-channel {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 10px;
		font-size: 14px;
		font-weight: 550;
	}
	.example-strip figcaption {
		margin-top: 20px;
		font-size: 12px;
		line-height: 1.6;
	}
	.next-step {
		display: grid;
		gap: 24px;
		align-items: end;
		margin-top: 48px;
		padding-top: 32px;
		border-top: 1px solid var(--border);
	}
	.next-step > div:first-child {
		max-width: 70ch;
	}
	.trial-note {
		margin-top: 12px;
		color: var(--muted-foreground);
		font-size: 12px;
	}
	@media (min-width: 768px) {
		.example-strip ul {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.next-step {
			grid-template-columns: 1fr auto;
			gap: 48px;
		}
	}
	aside h2 {
		font-size: 22px;
		font-weight: 550;
	}
	aside p {
		margin-top: 12px;
		color: var(--muted-foreground);
		font-size: 15px;
		line-height: 1.7;
	}
	aside a:not(:global([data-slot='button'])) {
		display: inline-flex;
		min-height: 44px;
		align-items: center;
		gap: 8px;
		margin-top: 12px;
		border-radius: 4px;
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	@media (min-width: 1024px) {
		.channel-grid {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 16px;
		}
		.channel {
			padding: 24px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.channel {
			transition: none;
		}
		.channel:hover,
		.channel:active {
			transform: none;
		}
	}
</style>
