<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import { ditherSurface } from '@openpost/dither';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import GitHubStarPill from '../_components/GitHubStarPill.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';
	import {
		discordCommunityUrl,
		githubUrl,
		availableChannelCount,
		selfHostingDocsUrl,
		supportEmail,
		supportMailUrl
	} from '../_marketing';

	const facts = [
		{
			value: String(availableChannelCount),
			label: 'networks to post to',
			href: '/platforms'
		},
		{
			value: 'AGPL-3.0',
			label: 'open-source license',
			href: `${githubUrl}/blob/main/LICENSE`
		},
		{
			value: '$0',
			label: 'to host it yourself',
			href: selfHostingDocsUrl
		},
		{ value: '1', label: 'person building it in Porto', href: undefined }
	];

	const principles = [
		{
			title: 'You keep the wheel',
			text: 'AI can help with a draft, but you pick the words and when it goes out.'
		},
		{
			title: 'Say what actually happened',
			text: 'Every post shows whether it went out or failed, and why. When a network can’t do something, OpenPost tells you.'
		},
		{
			title: 'Never lock you in',
			text: 'Let me host it for you, or take the code and run it on your own server.'
		}
	];

	const contacts = [
		{
			title: 'Discord',
			text: 'Report a bug or tell me what’s missing. I answer there myself.',
			href: discordCommunityUrl,
			label: 'Join Discord'
		},
		{
			title: 'GitHub',
			text: 'Read the source or open an issue.',
			href: githubUrl,
			label: 'Open the repository'
		},
		{
			title: 'Email',
			text: 'For account and billing help, or anything private.',
			href: supportMailUrl,
			label: supportEmail
		}
	];
</script>

<article class="about marketing-shell">
	<PageHero>
		{#snippet title()}I’m Rodrigo, and I build <HeroAccent>OpenPost</HeroAccent>{/snippet}
		{#snippet lead()}
			<p>
				I run it on my own from Porto, Portugal. It’s open source and independent, made for people
				with a business to run.
			</p>
		{/snippet}
		{#snippet aside()}
			<figure class="place" dir="ltr">
				<div class="place-chart" aria-hidden="true">
					<span class="place-coords">41.15° N<br />8.61° W</span>
					<div class="globe-crop">
						<div
							class="globe"
							data-dither-panel
							use:ditherSurface={{ direction: 'left', kind: 'button' }}
						>
							<svg viewBox="-101 -101 202 202" fill="none" stroke="currentColor">
								<g transform="rotate(-18)">
									<g opacity="0.65">
										<circle r="100" />
										<ellipse rx="34.2" ry="100" />
										<ellipse rx="64.28" ry="100" />
										<ellipse rx="86.6" ry="100" />
										<path
											d="M0 -100V100 M-100 0H100 M-94 -34.2H94 M-94 34.2H94 M-76.6 -64.28H76.6 M-76.6 64.28H76.6 M-50 -86.6H50 M-50 86.6H50"
										/>
									</g>
									<!-- Orthographic view centred at 31.39° E, with Porto 40° west of centre. -->
									<g transform="translate(-48.4 -65.8)">
										<circle r="14" fill="var(--marketing-lilac)" stroke-width="1.5" />
										<circle r="7" fill="currentColor" />
									</g>
								</g>
							</svg>
						</div>
					</div>
				</div>
				<figcaption>
					<strong>Rodrigo Martins Dias</strong>
					<span>Porto, Portugal</span>
				</figcaption>
			</figure>
		{/snippet}
	</PageHero>

	<section class="story section-pad" aria-labelledby="story-title">
		<div class="section-head" use:reveal>
			<h2 id="story-title" class="section-heading">Why I built it</h2>
		</div>
		<div class="story-copy" use:reveal>
			<p>
				When you work for yourself, the product and the marketing land on the same desk. One update
				turns into editing media and rewriting the same post across networks.
			</p>
			<p>
				I built OpenPost so you can finish your posts and media in one sitting, then get back to
				your actual work. When something breaks or you have a question, you reach me directly.
			</p>
		</div>
	</section>

	<section class="built" aria-labelledby="built-title">
		<h2 id="built-title" class="built-title">How it’s built</h2>
		<dl class="facts">
			{#each facts as fact, index (fact.label)}
				<div class="fact" use:reveal={{ delay: index * STAGGER_MS }}>
					<dt>{fact.label}</dt>
					<dd>
						{#if fact.href}
							<a class="focus-ring" href={fact.href}>{fact.value}</a>
						{:else}
							{fact.value}
						{/if}
					</dd>
				</div>
			{/each}
		</dl>
		<GitHubStarPill label="Star on GitHub" />
	</section>

	<section class="principles section-pad" aria-labelledby="principles-title">
		<div class="section-head" use:reveal>
			<h2 id="principles-title" class="section-heading">How I decide what to build</h2>
		</div>
		<ul class="cards">
			{#each principles as principle, index (principle.title)}
				<li class="card" use:reveal={{ delay: index * STAGGER_MS }}>
					<h3>{principle.title}</h3>
					<p>{principle.text}</p>
				</li>
			{/each}
		</ul>
	</section>

	<section class="reach" aria-labelledby="reach-title">
		<div class="section-head" use:reveal>
			<h2 id="reach-title" class="section-heading">Talk to me</h2>
			<p class="section-lead">Every message goes straight to me.</p>
		</div>
		<ul class="cards">
			{#each contacts as contact, index (contact.title)}
				<li use:reveal={{ delay: index * STAGGER_MS }}>
					<a
						class="contact focus-ring"
						href={contact.href}
						rel={contact.href.startsWith('http') ? 'noreferrer' : undefined}
					>
						<h3>{contact.title}</h3>
						<p>{contact.text}</p>
						<span class="contact-link"
							>{contact.label}
							<ArrowUpRight size={16} aria-hidden="true" /></span
						>
					</a>
				</li>
			{/each}
		</ul>
	</section>
</article>

<style>
	.about {
		padding-bottom: clamp(56px, 8vw, 96px);
		overflow-wrap: anywhere;
	}

	.place {
		--inset: clamp(24px, 3vw, 36px);
		container-type: inline-size;
		overflow: clip;
		display: grid;
		align-content: space-between;
		gap: 48px;
		min-height: clamp(240px, 26vw, 340px);
		padding: var(--inset);
		border-radius: 20px;
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.place-chart {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		gap: 14px;
		margin-inline-end: calc(-1 * var(--inset));
	}
	.globe-crop {
		width: min(100%, clamp(100px, 11vw, 150px));
		margin-block: calc(-1 * var(--inset)) -32px;
		justify-self: end;
	}
	.globe {
		margin-block-start: -8%;
		width: 140%;
		border-radius: 50%;
		pointer-events: none;
	}
	.globe::before {
		opacity: 0.38;
		mask-repeat: repeat-y;
	}
	@media (forced-colors: active) {
		.globe {
			display: none;
		}
	}
	.place-coords {
		font-variant-numeric: tabular-nums;
		font-size: min(17cqi, clamp(32px, 4vw, 52px));
		font-weight: 600;
		line-height: 1.05;
		letter-spacing: -0.03em;
	}
	.place figcaption {
		position: relative;
		display: grid;
		gap: 4px;
		font-size: 16px;
		line-height: 1.5;
	}
	.place strong {
		font-size: 19px;
		font-weight: 650;
	}

	.story {
		display: grid;
		gap: 0 64px;
		border-top: 1px solid var(--border);
	}
	.story-copy {
		display: grid;
		gap: 20px;
		max-width: 62ch;
	}
	.story-copy p {
		font-size: 18px;
		line-height: 1.7;
	}
	@media (min-width: 900px) {
		.story {
			grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
			align-items: start;
		}
	}

	.built {
		display: grid;
		gap: 24px;
		justify-items: start;
		padding: clamp(24px, 4vw, 48px);
		border-radius: 20px;
		background: var(--marketing-section);
	}
	.built-title {
		font-size: 15px;
		font-weight: 650;
	}
	.facts {
		display: grid;
		width: 100%;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 28px 24px;
	}
	.fact {
		display: flex;
		flex-direction: column-reverse;
		gap: 6px;
	}
	.fact dt {
		font-size: 15px;
		line-height: 1.45;
		color: var(--muted-foreground);
	}
	.fact dd {
		font-size: clamp(30px, 4vw, 48px);
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.035em;
		font-variant-numeric: tabular-nums;
	}
	.fact dd a {
		border-radius: 6px;
		text-decoration: underline;
		text-decoration-color: var(--border);
		text-decoration-thickness: 2px;
		text-underline-offset: 8px;
	}
	.fact dd a:hover {
		text-decoration-color: currentColor;
	}
	@media (min-width: 900px) {
		.facts {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}

	.cards {
		display: grid;
		gap: 16px;
	}
	@media (min-width: 768px) {
		.cards {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 24px;
		}
	}
	.card,
	.contact {
		display: grid;
		align-content: start;
		gap: 10px;
		height: 100%;
		padding: 28px;
		border-radius: 16px;
	}
	.card {
		background: var(--marketing-section);
	}
	.card:nth-child(1) {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.card:nth-child(2) {
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.card:nth-child(3) {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	h3 {
		font-size: 22px;
		font-weight: 600;
		letter-spacing: -0.02em;
	}
	.card p,
	.contact p {
		font-size: 16px;
		line-height: 1.65;
	}
	.contact {
		border: 1px solid var(--border);
		transition:
			border-color var(--theme-duration-normal) var(--marketing-ease-out),
			transform var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.contact p {
		color: var(--muted-foreground);
	}
	.contact:hover {
		border-color: var(--muted-foreground);
	}
	.contact:active {
		transform: scale(0.97);
	}
	.contact-link {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		margin-top: 4px;
		font-size: 15px;
		font-weight: 600;
		text-decoration: underline;
		text-underline-offset: 5px;
		overflow-wrap: anywhere;
	}
	@media (prefers-reduced-motion: reduce) {
		.contact {
			transition: none;
		}
		.contact:active {
			transform: none;
		}
	}
</style>
