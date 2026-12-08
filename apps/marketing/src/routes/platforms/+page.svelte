<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import { Button } from '@openpost/ui/components/button';
	import PlatformGlyph from '../_components/PlatformGlyph.svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';
	import {
		availableChannelCount,
		availablePlatforms,
		managedSignupUrl,
		managedTrialNote,
		pendingCertificationTag,
		platforms
	} from '../_marketing';
	import PlatformPreview from './_components/PlatformPreview.svelte';
	import { getChannelStory } from './_stories';

	type Kind = 'text' | 'image' | 'video';
	const kindLabels = { text: 'Text', image: 'Images', video: 'Video' } satisfies Record<
		Kind,
		string
	>;

	// What a channel can carry, read from its formats: the format name and the media it accepts.
	const kindsOf = (platform: (typeof platforms)[number]): Kind[] => {
		const formats = platform.formats.map((format) =>
			`${format.name} ${format.media}`.toLowerCase()
		);
		const kinds: Kind[] = [];
		if (formats.some((text) => /text|post|thread|message|discussion|link|commit/.test(text)))
			kinds.push('text');
		if (formats.some((text) => /image|photo|carousel|album|gif|png|jpeg/.test(text)))
			kinds.push('image');
		if (formats.some((text) => /video|short|reel|mp4/.test(text))) kinds.push('video');
		return kinds;
	};

	const groupDefs = [
		{
			name: 'Social networks',
			slugs: ['instagram', 'facebook', 'linkedin', 'x', 'threads', 'bluesky']
		},
		{ name: 'Video', slugs: ['youtube', 'tiktok', 'peertube'] },
		{ name: 'The fediverse', slugs: ['mastodon', 'pixelfed', 'lemmy', 'piefed'] },
		{ name: 'Chat and code', slugs: ['discord', 'telegram', 'devnull'] }
	];
	const toCard = (platform: (typeof platforms)[number], pending = false) => ({
		...platform,
		kinds: pending ? [] : kindsOf(platform),
		pending
	});
	// Groups hold only channels you can use today, so their counts add up to the headline.
	const groups = groupDefs.map((group) => ({
		name: group.name,
		pending: false,
		channels: group.slugs.flatMap((slug) =>
			availablePlatforms.filter((platform) => platform.slug === slug).map((p) => toCard(p))
		)
	}));
	// An available channel nobody placed in a group still shows up, under "More".
	const placed = new Set(groupDefs.flatMap((group) => group.slugs));
	const unplaced = availablePlatforms.filter((platform) => !placed.has(platform.slug));
	if (unplaced.length)
		groups.push({ name: 'More', pending: false, channels: unplaced.map((p) => toCard(p)) });
	// Channels waiting on certification are listed last, outside the count.
	const pendingChannels = platforms.filter((platform) => platform.tag === pendingCertificationTag);
	if (pendingChannels.length)
		groups.push({
			name: 'Pending certification',
			pending: true,
			channels: pendingChannels.map((p) => toCard(p, true))
		});

	let filter = $state<Kind | 'all'>('all');
	const shown = (kinds: Kind[]) => filter === 'all' || kinds.includes(filter);

	// One example post, previewed on three channels with the same preview the channel pages use.
	const withStory = platforms.flatMap((platform) => {
		const story = getChannelStory(platform.slug);
		return story ? [{ platform, story }] : [];
	});
	const sharedPost = withStory.find((item) => item.platform.slug === 'instagram')?.story;
	const examples = sharedPost
		? withStory
				.filter((item) => ['instagram', 'linkedin', 'facebook'].includes(item.platform.slug))
				.map((item) => ({
					platform: item.platform,
					story: { ...item.story, example: sharedPost.example, preview: sharedPost.preview }
				}))
		: [];
</script>

<div class="marketing-shell">
	<PageHero
		align="start"
		lead="Give each channel its own version of your post, and keep the work in one place. Pick a channel to see its formats and limits."
	>
		{#snippet title()}{availableChannelCount} channels.<br /><HeroAccent>One calendar.</HeroAccent
			>{/snippet}
	</PageHero>
</div>

<section class="marketing-shell directory" aria-label="Channels">
	<div class="filter" role="group" aria-label="Show channels that support">
		{#each ['all', 'text', 'image', 'video'] as const as kind (kind)}
			<button
				type="button"
				class="filter-chip focus-ring"
				aria-pressed={filter === kind}
				onclick={() => (filter = kind)}>{kind === 'all' ? 'All' : kindLabels[kind]}</button
			>
		{/each}
	</div>

	{#each groups as group (group.name)}
		{#if group.channels.some((channel) => shown(channel.kinds))}
			<div class="group">
				<h2 class="group-title">
					{group.name}
					{#if !group.pending}
						<span>{group.channels.filter((channel) => shown(channel.kinds)).length}</span>
					{/if}
				</h2>
				<ul class="channel-grid">
					{#each group.channels as platform, index (platform.slug)}
						<li hidden={!shown(platform.kinds)} use:reveal={{ delay: (index % 4) * STAGGER_MS }}>
							<a
								href={`/platforms/${platform.slug}`}
								class="channel focus-ring"
								class:pending={platform.pending}
							>
								<span class="channel-head">
									<span class="mark"
										><PlatformGlyph platform={platform.short} class="size-6" /></span
									>
									<span class="channel-name">{platform.name}</span>
									<ArrowUpRight size={18} aria-hidden="true" class="channel-arrow" />
								</span>
								{#if platform.pending}
									<span class="tag">{platform.tag}</span>
								{:else}
									<span class="channel-tag">{platform.tag}</span>
									<span class="formats">
										{#each platform.formats as format (format.name)}<span>{format.name}</span
											>{/each}
									</span>
								{/if}
							</a>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	{/each}
</section>

{#if examples.length}
	<section class="marketing-shell section-pad examples" aria-labelledby="example-title">
		<div class="section-head" use:reveal>
			<h2 id="example-title" class="section-heading">One post. Three versions.</h2>
			<p class="section-lead">
				The same idea, shaped for each channel, in the previews the app uses.
			</p>
		</div>
		<figure class="example-strip" data-agent-exclude>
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
	</section>
{/if}

<section class="marketing-shell next-step" aria-labelledby="next-step-title" use:reveal>
	<div>
		<h2 id="next-step-title">Check your channels before you commit.</h2>
		<p>
			OpenPost Cloud posting has not completed its final live checks yet. Each channel page explains
			the current availability and account requirements.
		</p>
		<a href="/contact" class="focus-ring marketing-link"
			>Ask about your accounts <ArrowUpRight size={16} /></a
		>
	</div>
	<div class="trial">
		<Button href={managedSignupUrl} size="lg" class="marketing-cta"
			>Start your free trial <ArrowRight data-icon="inline-end" /></Button
		>
		<p class="trial-note">{managedTrialNote}</p>
	</div>
</section>

<style>
	.directory {
		display: grid;
		gap: clamp(2.5rem, 5vw, 3.5rem);
		padding-bottom: clamp(3rem, 6vw, 5rem);
	}
	.filter {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.filter-chip {
		min-height: 2.75rem;
		padding-inline: 1.125rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--background);
		font-size: 0.9375rem;
		font-weight: 550;
		transition: transform var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.filter-chip:active {
		transform: scale(0.97);
	}
	.filter-chip[aria-pressed='true'] {
		border-color: var(--foreground);
		background: var(--foreground);
		color: var(--background);
	}
	.group-title {
		display: flex;
		align-items: baseline;
		gap: 0.625rem;
		margin-bottom: 1rem;
		font-size: 1.375rem;
		font-weight: 550;
		letter-spacing: -0.02em;
	}
	.group-title span {
		font-size: 0.9375rem;
		color: var(--muted-foreground);
	}
	.channel-grid {
		display: grid;
		gap: 0.75rem;
		padding: 0;
		list-style: none;
	}
	.channel-grid li {
		min-width: 0;
	}
	.channel-grid li[hidden] {
		display: none;
	}
	.channel {
		display: grid;
		align-content: start;
		gap: 0.625rem;
		height: 100%;
		min-width: 0;
		padding: 1.25rem;
		border: 1px solid var(--border);
		border-radius: 1rem;
		background: color-mix(in oklch, var(--card, var(--background)) 92%, var(--background));
		transition:
			transform var(--theme-duration-slow, 240ms) var(--marketing-ease-out),
			border-color var(--theme-duration-slow, 240ms) var(--marketing-ease-out);
	}
	.channel:active {
		transform: scale(0.97);
		transition-duration: var(--theme-duration-normal, 160ms);
	}
	@media (hover: hover) and (pointer: fine) {
		.channel:hover {
			transform: translateY(-3px);
			border-color: var(--foreground);
		}
	}
	.channel-head {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}
	.mark {
		display: grid;
		flex-shrink: 0;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		border-radius: 0.75rem;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.pending .mark {
		background: var(--marketing-section);
		color: var(--muted-foreground);
	}
	.channel-name {
		flex: 1;
		min-width: 0;
		font-size: 1.1875rem;
		font-weight: 600;
		letter-spacing: -0.015em;
		overflow-wrap: anywhere;
	}
	.channel :global(.channel-arrow) {
		flex-shrink: 0;
		color: var(--muted-foreground);
	}
	.channel-tag {
		font-size: 0.9375rem;
		line-height: 1.5;
	}
	.formats {
		display: flex;
		flex-wrap: wrap;
		gap: 0.375rem;
	}
	.formats span {
		padding: 0.1875rem 0.5rem;
		border-radius: 0.375rem;
		background: var(--marketing-section);
		font-size: 0.8125rem;
		line-height: 1.4;
	}
	.tag {
		justify-self: start;
		padding: 0.25rem 0.625rem;
		border-radius: 0.375rem;
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
		font-size: 0.8125rem;
		font-weight: 550;
	}
	.examples {
		border-top: 1px solid var(--border);
	}
	.example-strip {
		margin: 0;
		padding: clamp(20px, 4vw, 40px);
		border-radius: 16px;
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.example-strip ul {
		display: grid;
		gap: 16px;
		align-items: start;
		padding: 0;
		list-style: none;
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
		font-size: 13px;
		line-height: 1.6;
	}
	.next-step {
		display: grid;
		gap: 24px;
		align-items: end;
		padding-block: 32px 72px;
		border-top: 1px solid var(--border);
	}
	.next-step > div:first-child {
		max-width: 70ch;
	}
	.next-step h2 {
		font-size: clamp(1.375rem, 2.4vw, 1.75rem);
		font-weight: 550;
		letter-spacing: -0.02em;
	}
	.next-step p {
		margin-top: 12px;
		color: var(--muted-foreground);
		font-size: 1rem;
		line-height: 1.65;
	}
	.next-step .trial-note {
		font-size: 0.875rem;
	}
	.next-step .marketing-link {
		margin-top: 8px;
	}
	@media (min-width: 640px) {
		.channel-grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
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
	@media (min-width: 1024px) {
		.channel-grid {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 1rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.channel,
		.filter-chip {
			transition: none;
		}
		.channel:hover,
		.channel:active,
		.filter-chip:active {
			transform: none;
		}
	}
</style>
