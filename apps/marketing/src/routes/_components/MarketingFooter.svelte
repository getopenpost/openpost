<script lang="ts">
	import { DitherFade } from '@openpost/ui/components/dither';
	import { resolve } from '$app/paths';
	import AsciiWordmark from './AsciiWordmark.svelte';
	import GitHubStarPill from './GitHubStarPill.svelte';
	import HeroAccent from './HeroAccent.svelte';
	import PlatformGlyph from './PlatformGlyph.svelte';
	import ThemeImage from './ThemeImage.svelte';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Github from '@lucide/svelte/icons/github';
	import { Button } from '@openpost/ui/components/button';
	import Volume2 from '@lucide/svelte/icons/volume-2';
	import VolumeX from '@lucide/svelte/icons/volume-x';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { soundPreferences } from '#lib/stores/sound-preferences.svelte.ts';
	import {
		discordCommunityUrl,
		githubUrl,
		marketingNavigation,
		platforms,
		managedSignupUrl,
		managedTrialNote
	} from '../_marketing';
	import { getChannelStory } from '../platforms/_stories';
	import { openTelemetryPreferences } from '@openpost/telemetry';

	const linkGroups = marketingNavigation.footerGroups;
	// Community links are the project's own accounts; each gets its mark beside the name.
	const communityGlyphs = new Map([
		['X', 'x'],
		['Bluesky', 'bluesky'],
		['YouTube', 'youtube']
	]);
	const guides = platforms.filter((platform) => getChannelStory(platform.slug));

	function externalHref(source: string) {
		return { href: new URL(source).href } as const;
	}

	/** Glides the paper plane in once, then floats it only while it is on screen. */
	function paperPlane(node: HTMLElement) {
		if (node.getBoundingClientRect().top > innerHeight) node.dataset.plane = 'armed';
		const observer = new IntersectionObserver(([entry]) => {
			if (!entry) return;
			if (entry.isIntersecting && node.dataset.plane === 'armed') node.dataset.plane = 'flying';
			else if (entry.isIntersecting && !node.dataset.plane) node.dataset.plane = 'idle';
			node.toggleAttribute('data-offscreen', !entry.isIntersecting);
		});
		observer.observe(node);
		const settle = (event: TransitionEvent) => {
			if (event.target === node && event.propertyName === 'transform') node.dataset.plane = 'idle';
		};
		node.addEventListener('transitionend', settle);
		return {
			destroy() {
				observer.disconnect();
				node.removeEventListener('transitionend', settle);
			}
		};
	}
</script>

<footer class="marketing-footer">
	<!-- The coast from the top of the home page. The plane flies over it, and its hills become the footer. -->
	<div class="footer-air">
		<div class="footer-coast" aria-hidden="true">
			<ThemeImage
				lightSrc="/assets/marketing/coast-morning-1344.webp"
				darkSrc="/assets/marketing/coast-evening-1344.webp"
				alt=""
				width={1344}
				height={756}
			/>
			<DitherFade side="bottom" size="46%" color="--marketing-mint" />
		</div>
		<div class="footer-sendoff marketing-shell">
			<div class="sendoff-copy">
				<h2>Go make something<br /><HeroAccent>worth sharing.</HeroAccent></h2>
				<Button href={managedSignupUrl} size="lg" class="marketing-cta"
					>Start your free trial <ArrowRight data-icon="inline-end" /></Button
				>
				<p class="sendoff-proof">
					<span>{managedTrialNote}</span>
					<span class="dot" aria-hidden="true"></span>
					<span class="sendoff-star"><GitHubStarPill label="Open source on GitHub" /></span>
				</p>
			</div>
			<img
				class="paper-plane"
				src="/assets/marketing/paper-plane.webp"
				alt=""
				width="1000"
				height="667"
				loading="lazy"
				use:paperPlane
			/>
		</div>
	</div>
	<div class="footer-links">
		<div class="footer-wordmark marketing-shell"><AsciiWordmark /></div>
		<div class="footer-main marketing-shell">
			<div class="footer-brand">
				<a
					href={resolve('/')}
					class="focus-ring inline-flex min-h-11 items-center gap-2 rounded-md"
					aria-label="OpenPost home"
				>
					<ThemeImage
						lightSrc="/assets/brand/logo.svg"
						darkSrc="/assets/brand/logo-dark.svg"
						alt=""
						width={28}
						height={28}
						class="shrink-0"
					/>
					<span class="font-brand text-[15px] leading-none font-semibold tracking-[-0.02em]"
						>OpenPost</span
					>
				</a>
				<p class="mt-2 max-w-xs text-[15px] leading-6">
					Write posts, edit images and videos, and plan your week.
				</p>
				<p class="mt-2 text-sm leading-6 text-muted-foreground">Operated by Rodrigo Martins Dias</p>
				<a
					{...externalHref('https://www.google.com/preferences/source?q=openpo.st')}
					target="_blank"
					rel="noopener noreferrer"
					class="focus-ring mt-1 inline-flex min-h-11 items-center gap-1 rounded-md text-sm text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
				>
					Prefer OpenPost on Google <ArrowUpRight class="size-3.5" aria-hidden="true" />
				</a>
			</div>

			<div class="footer-columns">
				{#each linkGroups as group (group.title)}
					<div>
						<h2 class="footer-heading">{group.title}</h2>
						<ul class="footer-nav">
							{#each group.links as link (link.href)}
								<li>
									{#if link.href.startsWith('https://')}
										{@const community = group.title === 'Community'}
										<a
											{...externalHref(link.href)}
											target={community ? '_blank' : undefined}
											rel={community ? 'noreferrer' : undefined}
											class="focus-ring"
										>
											{#if link.href === discordCommunityUrl}
												<PlatformIcon platform="discord" class="size-4" />
											{:else if link.href === githubUrl}
												<Github class="size-4" aria-hidden="true" />
											{:else if communityGlyphs.has(link.label)}
												<PlatformGlyph platform={communityGlyphs.get(link.label)!} class="size-4" />
											{/if}
											{link.label}
										</a>
									{:else}
										<a href={resolve(link.href as '/')} class="focus-ring">{link.label}</a>
									{/if}
								</li>
							{/each}
						</ul>
					</div>
				{/each}
			</div>
		</div>

		<nav class="footer-guides marketing-shell" aria-labelledby="footer-guides">
			<h2 id="footer-guides" class="footer-heading">Publishing guides</h2>
			<ul class="platform-guides">
				{#each guides as platform (platform.slug)}
					<li>
						<a
							href={resolve(`platforms/${platform.slug}`)}
							class="focus-ring"
							aria-label={`${platform.name} publishing guide`}
						>
							<PlatformGlyph platform={platform.short} class="size-4 shrink-0" />
							<span>{platform.name}</span>
						</a>
					</li>
				{/each}
			</ul>
		</nav>
	</div>
	<div class="footer-bottom marketing-shell">
		<p class="footer-legal-note">
			<span>© 2026 OpenPost</span>
			<span>Made in Porto. For your business.</span>
		</p>
		<div class="footer-legal">
			<button
				type="button"
				class="focus-ring"
				aria-pressed={soundPreferences.enabled}
				onclick={() => soundPreferences.setEnabled(!soundPreferences.enabled)}
			>
				{#if soundPreferences.enabled}<Volume2 class="size-3.5" />{:else}<VolumeX
						class="size-3.5"
					/>{/if}
				Sound
			</button>
			<button type="button" class="focus-ring" onclick={openTelemetryPreferences}>
				Cookie preferences
			</button>
			<a class="focus-ring" href={resolve('privacy')}>Privacy</a>
			<a class="focus-ring" href={resolve('terms')}>Terms</a>
			<a class="focus-ring" href={resolve('refunds')}>Refunds</a>
			<a class="focus-ring" href={resolve('trust')}>Your data</a>
		</div>
	</div>
</footer>

<style>
	.marketing-footer {
		/* The green of the painted hills, so the artwork runs into the footer. */
		--marketing-mint: oklch(0.83 0.052 113);
		--marketing-mint-ink: oklch(0.25 0.035 135);
		margin-top: 64px;
	}
	.footer-air {
		position: relative;
		isolation: isolate;
		overflow: clip;
		/* Room for the hills under the words. */
		padding-bottom: clamp(8rem, 15.5vw, 16rem);
	}
	:global(.dark) .marketing-footer {
		--marketing-mint: oklch(0.25 0.022 110);
		--marketing-mint-ink: oklch(0.91 0.035 110);
	}
	.footer-coast {
		--span: max(100vw, 62rem);
		position: absolute;
		z-index: -1;
		bottom: 0;
		left: 50%;
		width: var(--span);
		height: calc(var(--span) * 0.4);
		overflow: clip;
		translate: -50%;
		mask-image: linear-gradient(transparent, #000 55%);
	}
	.footer-coast > :global(picture > img) {
		position: absolute;
		bottom: calc(var(--span) * -0.13);
		width: 100%;
		height: auto;
	}
	.footer-sendoff {
		position: relative;
		display: grid;
		grid-template-columns: 1fr 1fr;
		align-items: center;
		padding-block: 64px 56px;
	}
	.sendoff-copy {
		position: relative;
		z-index: 2;
	}
	.sendoff-copy h2 {
		font-size: clamp(32px, 4vw, 56px);
		letter-spacing: -0.035em;
		font-weight: 550;
		line-height: 1.12;
		margin-bottom: 28px;
	}
	.sendoff-proof {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 12px;
		margin-top: 14px;
		font-size: 14px;
	}
	.dot {
		width: 3px;
		height: 3px;
		border-radius: 50%;
		background: currentColor;
	}
	/* The shared pill is a bordered button by default; here it reads as one item of the line. */
	.sendoff-star :global(a) {
		min-height: 36px;
		padding-inline: 0;
		border: 0;
		color: var(--foreground);
		font-weight: 550;
		text-decoration: underline;
		text-decoration-color: var(--border);
		text-underline-offset: 4px;
	}
	.sendoff-star :global(a:hover) {
		text-decoration-color: currentColor;
	}
	@media (pointer: coarse) {
		.sendoff-star :global(a) {
			min-height: 44px;
		}
	}
	/* On phones the copy takes the full width and the plane flies below it. */
	@media (max-width: 640px) {
		.footer-sendoff {
			grid-template-columns: minmax(0, 1fr);
			padding-block: 48px 0;
		}
		.sendoff-copy h2 {
			font-size: clamp(28px, 8.4vw, 36px);
		}
		/* Stacked lines read cleaner than a wrapped run with a dangling separator. */
		.sendoff-proof {
			flex-direction: column;
			align-items: flex-start;
		}
		.sendoff-proof .dot {
			display: none;
		}
		/* The plane flies under the words, over the hills. */
		.footer-sendoff .paper-plane {
			position: relative;
			inset: auto;
			justify-self: end;
			width: min(62%, 260px);
			margin-top: -0.5rem;
		}
		.footer-air {
			padding-bottom: 5rem;
		}
	}
	.paper-plane {
		position: absolute;
		width: min(50%, 600px);
		height: auto;
		right: -8px;
		bottom: 0;
		z-index: 1;
		pointer-events: none;
		transition:
			opacity 700ms var(--marketing-ease-out),
			transform 700ms var(--marketing-ease-out);
	}
	/* Only set by JavaScript for a plane still below the viewport, so it is never hidden without it. */
	.paper-plane[data-plane='armed'] {
		opacity: 0;
		transform: translate(-14px, 12px) rotate(-4deg);
	}
	.paper-plane[data-plane='idle'] {
		animation: plane-float 6s ease-in-out infinite;
	}
	.paper-plane[data-offscreen] {
		animation-play-state: paused;
	}
	@keyframes plane-float {
		0%,
		100% {
			translate: 0 0;
		}
		50% {
			translate: 1px -4px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.paper-plane {
			transition: opacity 300ms var(--marketing-ease-out);
		}
		.paper-plane[data-plane='armed'] {
			transform: none;
		}
		.paper-plane[data-plane='idle'] {
			animation: none;
		}
	}

	.footer-links {
		position: relative;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.footer-wordmark {
		padding-top: 64px;
	}
	.footer-links :global(.text-muted-foreground) {
		color: color-mix(in oklch, var(--marketing-mint-ink) 80%, var(--marketing-mint));
	}

	.footer-main {
		display: grid;
		gap: 32px;
		padding-block: 32px 32px;
	}
	.footer-columns {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 28px 16px;
	}
	@media (min-width: 768px) {
		.footer-columns {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 24px;
		}
	}
	@media (min-width: 1024px) {
		.footer-main {
			grid-template-columns: minmax(0, 1.3fr) minmax(0, 4fr);
			gap: 48px;
			padding-block: 40px 40px;
		}
	}

	.footer-heading {
		margin-bottom: 6px;
		font-size: 13px;
		font-weight: 650;
		letter-spacing: 0.01em;
	}
	/* Each row is exactly one link tall, so neighbouring hit areas never overlap. */
	.footer-nav li {
		display: flex;
	}
	.footer-nav a {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 36px;
		border-radius: 6px;
		font-size: 15px;
		color: color-mix(in oklch, var(--marketing-mint-ink) 84%, var(--marketing-mint));
		transition: color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.footer-nav a:hover {
		color: var(--marketing-mint-ink);
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	@media (pointer: coarse), (max-width: 767px) {
		.footer-nav a {
			min-height: 44px;
		}
	}

	.footer-guides {
		padding-block: 24px 40px;
		border-top: 1px solid color-mix(in oklch, var(--marketing-mint-ink) 14%, transparent);
	}
	.platform-guides {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 4px;
		margin-inline: -10px;
	}
	.platform-guides a {
		display: inline-flex;
		min-height: 40px;
		align-items: center;
		gap: 8px;
		border-radius: 6px;
		padding-inline: 10px;
		color: color-mix(in oklch, var(--marketing-mint-ink) 84%, var(--marketing-mint));
		font-size: 14px;
		transition:
			background-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out),
			color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	@media (pointer: coarse) {
		.platform-guides a {
			min-height: 44px;
		}
	}
	@media (hover: hover) and (pointer: fine) {
		.platform-guides a:hover {
			background: color-mix(in oklch, var(--marketing-mint-ink) 8%, transparent);
			color: var(--marketing-mint-ink);
		}
	}

	.footer-bottom {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 4px 24px;
		padding-block: 10px;
		font-size: 13px;
		color: var(--muted-foreground);
	}
	.footer-legal-note {
		display: flex;
		flex-wrap: wrap;
		gap: 0 16px;
	}
	.footer-legal {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 20px;
	}
	.footer-legal :is(a, button) {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		border-radius: 6px;
		transition: color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.footer-legal :is(a, button):hover {
		color: var(--foreground);
	}
	/* Phones: the note on top, then the six controls as two rows of three aligned columns. */
	@media (max-width: 767px) {
		.footer-bottom {
			flex-direction: column;
			align-items: stretch;
			padding-block: 16px 8px;
		}
		.footer-legal {
			display: grid;
			grid-template-columns: repeat(3, auto);
			justify-content: space-between;
			gap: 0 12px;
		}
	}
</style>
