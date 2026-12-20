<script lang="ts">
	import { page } from '$app/state';
	import { error } from '@sveltejs/kit';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import { Button } from '@openpost/ui/components/button';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import HeroAccent from '../../_components/HeroAccent.svelte';
	import ProductScreenshot from '../../_components/ProductScreenshot.svelte';
	import PlatformPreview from '../_components/PlatformPreview.svelte';
	import {
		getPlatform,
		managedSignupUrl,
		managedTrialNote,
		supportMailUrl
	} from '../../_marketing';
	import { captures, type CaptureName } from '../../_captures';
	import { getChannelStory, type ChannelStory } from '../_stories';

	const platform = $derived.by(() => {
		const found = getPlatform(page.params.slug ?? '');
		if (!found) error(404, 'Platform not found');
		return found;
	});
	const story = $derived(getChannelStory(platform.slug));
	// The hero ring sits on the last two words of the title, as on the other inner pages.
	const titleWords = $derived(story?.title.split(' ') ?? []);
	const titleStart = $derived(titleWords.slice(0, -2).join(' '));
	const titleEnd = $derived(titleWords.slice(-2).join(' '));
	// The story names a product area; the calendar is shown through its readable detail crop.
	const visualCapture = {
		main: 'main',
		'image-editor': 'image-editor',
		'video-editor': 'video-editor',
		calendar: 'calendar-detail'
	} satisfies Record<ChannelStory['visual'], CaptureName>;
	const capture = $derived(story ? captures[visualCapture[story.visual]] : undefined);
	// One number format on the page: limits come from data with plain numbers, so group thousands here.
	const withThousands = (text: string) =>
		text.replace(/\b\d{4,}\b/g, (digits) => Number(digits).toLocaleString('en-US'));
</script>

<div class="marketing-shell channel-page">
	<a href="/platforms" class="focus-ring text-link"><ArrowLeft size={16} /> All channels</a>
	{#if story}
		<section class="channel-hero" aria-labelledby="channel-title">
			<div>
				<h1 id="channel-title" class="marketing-title marketing-title--compact">
					{titleStart}{' '}<HeroAccent>{titleEnd}</HeroAccent>
				</h1>
				<p class="marketing-copy">{story.intro}</p>
				<Button href={managedSignupUrl} size="lg" class="marketing-cta"
					>Start your free trial <ArrowRight data-icon="inline-end" /></Button
				>
				<p class="trial-note">{managedTrialNote}</p>
				<aside class="availability" aria-label={`${platform.name} availability`}>
					<p>
						{platform.managedCertificationState === 'no_current_claim'
							? `${platform.name} posting is awaiting final live checks.`
							: `Posting is verified for ${platform.certifiedOutputProfiles.join(', ')}. Available options still depend on your account.`}
						<a href={supportMailUrl}>Ask us about availability</a> before you rely on it.
					</p>
				</aside>
			</div>
			<figure class="channel-example" data-agent-exclude>
				<p class="example-label">{story.angle}</p>
				<PlatformPreview {platform} {story} />
				<figcaption>Example post. Yours starts with your business.</figcaption>
			</figure>
		</section>
		<section class="spec" aria-labelledby="spec-title">
			<h2 id="spec-title">{platform.name} formats and limits</h2>
			<div class="spec-grid">
				<dl class="spec-formats">
					{#each platform.formats as format (format.name)}
						<div>
							<dt>{format.name}</dt>
							<dd><span>Text</span>{withThousands(format.text)}</dd>
							<dd><span>Media</span>{withThousands(format.media)}</dd>
						</div>
					{/each}
				</dl>
				<div class="spec-limits">
					<h3>Limits</h3>
					<ul>
						{#each platform.limits as limit (limit)}<li>{withThousands(limit)}</li>{/each}
					</ul>
					<p class="spec-auth"><span>Connection</span>{platform.auth}</p>
				</div>
			</div>
		</section>
		<section class="channel-story">
			<div class="story-copy">
				{#each story.sections as section (section.title)}
					<article>
						<h2>{section.title}</h2>
						<p>{section.text}</p>
					</article>
				{/each}
			</div>
			<figure class="story-product">
				<ProductScreenshot
					lightSrc={capture?.light}
					darkSrc={capture?.dark}
					lightSrcset={capture && 'lightSrcset' in capture ? capture.lightSrcset : undefined}
					darkSrcset={capture && 'darkSrcset' in capture ? capture.darkSrcset : undefined}
					sizes="(min-width: 960px) 55vw, 100vw"
					alt={`OpenPost ${story.visual.replaceAll('-', ' ')} for preparing ${platform.name} content`}
					label={`${platform.name} workflow`}
				/>
				<figcaption>The tools for your next {platform.name} post, already together.</figcaption>
			</figure>
		</section>
		<section class="ideas-section">
			<h2>Three ideas for your next post.</h2>
			<ul>
				{#each story.ideas as idea (idea)}<li>
						<ArrowRight size={20} aria-hidden="true" />{idea}
					</li>{/each}
			</ul>
		</section>
		<section class="channel-faq" aria-labelledby="channel-questions">
			<div>
				<h2 id="channel-questions">A little more about<br />{platform.name}.</h2>
				<a href={platform.docsUrl} class="focus-ring text-link" data-sveltekit-reload
					>Help with connecting accounts <ArrowRight size={16} /></a
				>
			</div>
			<div class="faq-list">
				<details open>
					<summary class="focus-ring">{story.question}</summary>
					<p>{story.answer}</p>
				</details>
				<details>
					<summary class="focus-ring">What can I prepare for {platform.name}?</summary>
					<p>
						OpenPost includes these formats. Check the options available to your account before
						scheduling.
					</p>
					<ul>
						{#each platform.formats as format (format.name)}<li>
								<strong>{format.name}</strong>: {withThousands(format.media)}
							</li>{/each}
					</ul>
				</details>
				<details>
					<summary class="focus-ring">Can I prepare posts for other channels too?</summary>
					<p>
						Yes. Start with one idea, select your accounts, then change the text and media for each
						channel. Your drafts and planned posts stay together in one calendar.
					</p>
					<a href="/platforms">Explore the other channels</a>
				</details>
				<details>
					<summary class="focus-ring">Do I need to install anything?</summary>
					<p>
						No. OpenPost Cloud runs in your browser. You can also try the free image and video
						editors before creating an account. Full video editing works best in desktop Chrome or
						Edge.
					</p>
					<a href="/tools">Try the free tools</a>
				</details>
			</div>
		</section>
	{:else}
		<section class="channel-unavailable">
			<PlatformIcon platform={platform.short} class="size-10" />
			<h1 class="marketing-title">{platform.name} is not available yet.</h1>
			<p class="marketing-copy">
				You cannot connect or publish to {platform.name} in OpenPost right now. Explore the other channels,
				or contact us if this is the one your business needs.
			</p>
			<Button href="/platforms">Explore other channels <ArrowRight data-icon="inline-end" /></Button
			><a class="focus-ring text-link" href={supportMailUrl}>Ask about {platform.name}</a>
		</section>
	{/if}
</div>

<style>
	.channel-page {
		padding-top: 28px;
		overflow-wrap: anywhere;
	}
	.channel-hero {
		display: grid;
		gap: 56px;
		align-items: center;
		padding: 40px 0 64px;
	}
	h1 {
		margin: 0 0 24px;
	}
	h1 > :global(span) {
		white-space: normal;
	}
	.channel-hero :global(.marketing-copy) {
		margin-bottom: 28px;
	}
	.trial-note {
		font-size: 14px;
		color: var(--muted-foreground);
		margin-top: 12px;
	}
	.channel-example {
		margin: 0;
		padding: clamp(20px, 4vw, 48px);
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
		border-radius: 16px;
		min-width: 0;
	}
	.example-label {
		margin-bottom: 28px;
		max-width: 24ch;
		font-size: 26px;
		line-height: 1.2;
		font-weight: 550;
		letter-spacing: -0.025em;
	}
	figcaption {
		margin-top: 20px;
		font-size: 12px;
		line-height: 1.6;
	}
	.availability {
		margin-top: 20px;
		padding-top: 16px;
		border-top: 1px solid var(--border);
		font-size: 14px;
		line-height: 1.7;
	}
	.availability p {
		color: var(--muted-foreground);
	}
	a:not(:global([data-slot='button'])) {
		text-underline-offset: 4px;
	}
	.availability a,
	.channel-faq a {
		color: var(--foreground);
		text-decoration: underline;
	}
	.channel-story {
		display: grid;
		gap: 48px;
		padding-block: 88px;
		align-items: center;
	}
	.story-copy {
		display: grid;
		gap: 40px;
	}
	h2 {
		font-size: clamp(28px, 3.2vw, 42px);
		line-height: 1.15;
		font-weight: 550;
		letter-spacing: -0.03em;
		text-wrap: balance;
	}
	.story-copy h2 {
		font-size: 28px;
	}
	.story-copy p {
		margin-top: 14px;
		color: var(--muted-foreground);
		line-height: 1.75;
		max-width: 65ch;
	}
	.story-product {
		min-width: 0;
		padding: 20px;
		border-radius: 16px;
		background: var(--marketing-section);
	}
	.story-product figcaption {
		color: var(--muted-foreground);
	}
	.ideas-section {
		display: grid;
		gap: 36px;
		align-items: center;
		padding: clamp(24px, 5vw, 60px);
		border-radius: 16px;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.ideas-section li {
		display: flex;
		align-items: center;
		gap: 16px;
		padding-block: 20px;
		border-bottom: 1px solid color-mix(in oklch, currentColor 20%, transparent);
		line-height: 1.6;
	}
	.ideas-section :global(svg) {
		flex-shrink: 0;
	}
	.channel-faq {
		display: grid;
		gap: 40px;
		padding-block: 88px;
	}
	.channel-faq li {
		margin-top: 10px;
	}
	.text-link {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		font-size: 14px;
		border-radius: 4px;
	}
	.channel-unavailable {
		padding-block: 64px 100px;
	}
	.channel-unavailable .marketing-copy {
		margin-bottom: 24px;
	}
	.channel-unavailable .text-link {
		margin-left: 24px;
	}
	.spec {
		padding: clamp(32px, 5vw, 56px);
		border-radius: 16px;
		background: var(--marketing-section);
	}
	.spec h2 {
		font-size: clamp(24px, 2.4vw, 32px);
	}
	.spec-grid {
		display: grid;
		gap: 32px;
		margin-top: 28px;
	}
	.spec-formats {
		display: grid;
		gap: 0;
		margin: 0;
	}
	.spec-formats > div {
		display: grid;
		gap: 6px;
		padding-block: 16px;
		border-top: 1px solid var(--border);
	}
	.spec-formats dt,
	.spec-limits h3 {
		font-weight: 600;
		font-size: 17px;
	}
	.spec-formats dd {
		display: grid;
		grid-template-columns: 4.5em minmax(0, 1fr);
		margin: 0;
		font-size: 16px;
		line-height: 1.5;
	}
	.spec-formats dd span,
	.spec-auth span {
		color: var(--muted-foreground);
		font-size: 14px;
	}
	.spec-limits {
		padding-top: 16px;
		border-top: 1px solid var(--border);
	}
	.spec-limits ul {
		display: grid;
		gap: 10px;
		margin-top: 12px;
		padding-left: 1.1em;
		list-style: disc;
		font-size: 16px;
		line-height: 1.55;
	}
	.spec-auth {
		display: grid;
		gap: 2px;
		margin-top: 20px;
		font-size: 16px;
	}
	@container (max-width: 10rem) {
		.channel-example :global(.platform-threads .micro-post) {
			grid-template-columns: minmax(0, 1fr);
			gap: 8px;
			padding-inline: 12px;
		}
		.channel-example :global(.preview-actions) {
			flex-wrap: wrap;
		}
	}
	@media (min-width: 960px) {
		.channel-hero {
			grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
		}
		.spec-grid {
			grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
			gap: 56px;
		}
		.channel-story {
			grid-template-columns: 0.85fr 1.15fr;
		}
		.ideas-section,
		.channel-faq {
			grid-template-columns: 0.9fr 1.1fr;
		}
	}
	@media (max-width: 600px) {
		h1 {
			font-size: min(2rem, 14vw);
		}
		.channel-hero {
			gap: 32px;
		}
		.channel-story,
		.channel-faq {
			padding-block: 56px;
		}
	}
</style>
