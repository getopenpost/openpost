<script lang="ts">
	import { externalHref } from '#lib/web-address.ts';
	import { ArrowLeft, ArrowRight } from '@lucide/svelte';
	import { Button } from '@openpost/ui/components/button';
	import { browserExtensions, type BrowserExtension } from '@openpost/social-images/marketing';

	let { extension }: { extension: BrowserExtension } = $props();
	const other = $derived(browserExtensions.find((item) => item.slug !== extension.slug));
	const instructions = $derived(`${extension.repository}#install`);
</script>

<section class="extension-page marketing-shell">
	<a class="marketing-link focus-ring" href="/tools#extensions">
		<ArrowLeft size={16} aria-hidden="true" /> Browser extensions
	</a>
	<header>
		<div>
			<h1 class="marketing-title marketing-title--compact">{extension.name}</h1>
			<p class="section-lead">{extension.description}</p>
			<p>{extension.cost}</p>
			<div class="links install">
				<Button
					class="marketing-cta focus-ring"
					size="lg"
					href={externalHref(extension.chromeStoreUrl) ?? instructions}
				>
					{extension.chromeStoreUrl ? 'Add to Chrome' : 'Install from GitHub'}
					<ArrowRight data-icon="inline-end" aria-hidden="true" />
				</Button>
				{#if extension.firefoxStoreUrl}
					<Button
						class="focus-ring"
						variant="outline"
						href={externalHref(extension.firefoxStoreUrl)}>Add to Firefox</Button
					>
				{/if}
				{#if extension.chromeStoreUrl}
					<a class="marketing-link focus-ring" href={instructions}>Installation guide</a>
				{/if}
			</div>
			<p class="support">Works in Chrome, Brave, Edge and Firefox.</p>
			<div class="links">
				<a class="marketing-link focus-ring" href="#privacy">Privacy policy</a>
				<a class="marketing-link focus-ring" href={extension.repository}>Source code</a>
			</div>
		</div>
		<figure>
			<a
				class="preview focus-ring"
				class:blue={extension.tone === 'blue'}
				href={extension.screenshot}
				aria-label={`View full size: ${extension.screenshotAlt}`}
			>
				<img
					src={extension.screenshot}
					alt={extension.screenshotAlt}
					width={extension.screenshotWidth}
					height={extension.screenshotHeight}
					fetchpriority="high"
				/>
			</a>
			<figcaption>{extension.screenshotCaption}</figcaption>
		</figure>
	</header>
	<div data-agent-include="tool-explanation">
		<section class="benefits" aria-label="What the extension does">
			{#each extension.benefits as benefit (benefit.title)}
				<div>
					<h2>{benefit.title}</h2>
					<p>{benefit.text}</p>
				</div>
			{/each}
		</section>
		<section class="setup">
			<h2>Get started</h2>
			<ol>
				{#each extension.setup as step (step)}<li>{step}</li>{/each}
			</ol>
			<div class="faq-list">
				<details>
					<summary class="focus-ring">Settings screenshots</summary>
					<div class="gallery">
						{#each extension.screenshots as screenshot (screenshot.src)}
							<figure>
								<a
									class="focus-ring"
									href={screenshot.src}
									aria-label={`View full size: ${screenshot.alt}`}
								>
									<img
										src={screenshot.src}
										alt={screenshot.alt}
										width={screenshot.width}
										height={screenshot.height}
										loading="lazy"
									/>
								</a>
								<figcaption>{screenshot.caption}</figcaption>
							</figure>
						{/each}
					</div>
				</details>
			</div>
		</section>
		<section id="privacy">
			<h2>Privacy policy</h2>
			<p>
				Updated {extension.privacyUpdated}. This policy covers only the {extension.name} extension.
			</p>
			<p>{extension.privacy}</p>
			{#each extension.privacySections as section (section.title)}
				<h3>{section.title}</h3>
				<p>{section.text}</p>
			{/each}
			<a class="marketing-link focus-ring" href={`${extension.repository}/issues`}>
				Contact the project <ArrowRight size={16} aria-hidden="true" />
			</a>
		</section>
		{#if other}
			<a class="other-extension marketing-link focus-ring" href={`/tools/${other.slug}`}>
				{other.name}<ArrowRight size={18} aria-hidden="true" />
			</a>
		{/if}
	</div>
</section>

<style>
	.extension-page {
		padding-block: 24px 64px;
	}
	header,
	.benefits,
	#privacy {
		padding-block: clamp(24px, 4vw, 48px);
		border-bottom: 1px solid var(--border);
	}
	.setup {
		padding-block-start: clamp(24px, 4vw, 48px);
	}
	header,
	.benefits,
	.gallery {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: clamp(24px, 4vw, 48px);
	}
	header {
		align-items: center;
	}
	p,
	ol {
		max-width: 72ch;
		margin-top: 12px;
		color: var(--muted-foreground);
		line-height: 1.65;
	}
	.links {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px 20px;
	}
	.install {
		margin-top: 24px;
	}
	.support,
	figcaption {
		margin-top: 10px;
		font-size: 14px;
		color: var(--muted-foreground);
	}
	figure a {
		display: block;
		border-radius: 12px;
	}
	.preview {
		padding: clamp(12px, 2vw, 28px);
		background: var(--marketing-lilac);
	}
	.preview.blue {
		background: var(--marketing-blue);
	}
	img {
		display: block;
		max-width: 100%;
		height: auto;
		margin-inline: auto;
		border-radius: 8px;
	}
	h2 {
		font-size: 23px;
		font-weight: 550;
		line-height: 1.3;
		letter-spacing: -0.025em;
		text-wrap: balance;
	}
	ol {
		list-style: decimal;
		padding-inline-start: 24px;
	}
	li + li,
	#privacy a {
		margin-top: 8px;
	}
	.faq-list {
		margin-top: 24px;
	}
	.faq-list details .gallery {
		max-width: none;
		padding: 6px;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr));
	}
	#privacy {
		scroll-margin-top: 100px;
	}
	h3 {
		font-size: 18px;
		font-weight: 550;
		margin-top: 24px;
	}
	.other-extension {
		margin-top: 16px;
	}
	@media (min-width: 900px) {
		header {
			grid-template-columns: minmax(0, 4fr) minmax(0, 5fr);
		}
		.benefits {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
</style>
