<script lang="ts">
	import { DitherFade } from '@openpost/ui/components/dither';
	import { resolve } from '$app/paths';
	import AsciiWordmark from './AsciiWordmark.svelte';
	import GitHubStarPill from './GitHubStarPill.svelte';
	import HeroAccent from './HeroAccent.svelte';
	import PlatformGlyph from './PlatformGlyph.svelte';
	import ThemeImage from './ThemeImage.svelte';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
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

	const linkGroups = marketingNavigation.footerGroups.filter(
		(group) => group.title !== 'Community'
	);
	const communityLinks =
		marketingNavigation.footerGroups.find((group) => group.title === 'Community')?.links ?? [];
	const discord = communityLinks.find((link) => link.href === discordCommunityUrl);
	// Discord and GitHub get buttons; the remaining community links are the project's social accounts.
	const socialAccounts = communityLinks.filter(
		(link) => link.href !== discordCommunityUrl && link.href !== githubUrl
	);
	const socialIcons: Record<string, string> = { X: 'x', Bluesky: 'bluesky', YouTube: 'youtube' };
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
	<div class="footer-sendoff marketing-shell">
		<div class="sendoff-copy">
			<h2>Go make something<br /><HeroAccent>worth sharing.</HeroAccent></h2>
			<Button href={managedSignupUrl} size="lg"
				>Try OpenPost <ArrowUpRight data-icon="inline-end" /></Button
			>
			<p>{managedTrialNote}</p>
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
	<div class="footer-links">
		<!-- The send-off section dissolves into the footer instead of meeting it at a hard edge. -->
		<DitherFade side="top" size={88} color="--marketing-section" />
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
					<span class="font-brand text-sm leading-none font-semibold tracking-[-0.02em]"
						>OpenPost</span
					>
				</a>
				<p class="mt-3 max-w-sm text-sm leading-6 text-muted-foreground">
					Write posts, edit images and videos, and plan your week.
				</p>
				<p class="mt-2 text-sm leading-6 text-muted-foreground">Operated by Rodrigo Martins Dias</p>
				<a
					{...externalHref('https://www.google.com/preferences/source?q=openpo.st')}
					target="_blank"
					rel="noopener noreferrer"
					class="focus-ring mt-1 inline-flex min-h-9 items-center gap-1 rounded-md text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline [@media(pointer:coarse)]:min-h-11"
				>
					Prefer OpenPost on Google <ArrowUpRight class="size-3" aria-hidden="true" />
				</a>
			</div>

			{#each linkGroups as group (group.title)}
				<div>
					<h2 class="text-sm font-semibold">{group.title}</h2>
					<ul class="footer-nav mt-2 grid">
						{#each group.links as link (link.href)}
							<li>
								{#if link.href.startsWith('https://')}
									<a
										{...externalHref(link.href)}
										class="focus-ring inline-flex items-center rounded-md text-sm text-muted-foreground transition-colors hover:text-foreground"
									>
										{link.label}
									</a>
								{:else}
									<a
										href={resolve(link.href as '/')}
										class="focus-ring inline-flex items-center rounded-md text-sm text-muted-foreground transition-colors hover:text-foreground"
									>
										{link.label}
									</a>
								{/if}
							</li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>

		<div class="footer-extras marketing-shell">
			<section class="footer-row" aria-labelledby="footer-community">
				<h2 id="footer-community" class="text-sm font-semibold">Community</h2>
				<div class="flex flex-wrap items-center gap-2">
					{#if discord}
						<a
							{...externalHref(discord.href)}
							target="_blank"
							rel="noreferrer"
							class="community-discord focus-ring inline-flex min-h-11 items-center gap-2 rounded-md px-3.5 text-sm font-medium transition-colors"
						>
							<PlatformIcon platform="discord" class="size-4" />
							Join the Discord
						</a>
					{/if}
					<GitHubStarPill label="Star on GitHub" class="community-github" />
				</div>
				<ul class="flex items-center gap-1" aria-label="Follow OpenPost">
					{#each socialAccounts as account (account.href)}
						<li>
							<a
								{...externalHref(account.href)}
								target="_blank"
								rel="noreferrer"
								class="social-link focus-ring inline-flex items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
								aria-label={`OpenPost on ${account.label}`}
							>
								<PlatformGlyph platform={socialIcons[account.label] ?? 'x'} class="size-4" />
							</a>
						</li>
					{/each}
				</ul>
			</section>

			<nav class="footer-row" aria-labelledby="footer-guides">
				<h2 id="footer-guides" class="text-sm font-semibold">Publishing guides</h2>
				<ul class="platform-guides">
					{#each guides as platform (platform.slug)}
						<li>
							<a
								href={resolve(`platforms/${platform.slug}`)}
								class="focus-ring"
								aria-label={`${platform.name} publishing guide`}
							>
								<PlatformGlyph platform={platform.short} class="size-5 shrink-0" />
								<span>{platform.name}</span>
							</a>
						</li>
					{/each}
				</ul>
			</nav>
		</div>
	</div>
	<div class="border-t">
		<div
			class="marketing-shell flex flex-col gap-3 py-4 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between"
		>
			<span>© 2026 OpenPost</span>
			<span class="flex flex-wrap items-center gap-x-5 gap-y-1">
				<span class="hidden sm:inline">Made in Porto. For your business.</span>
				<button
					type="button"
					class="focus-ring inline-flex min-h-11 items-center gap-1.5 rounded-md transition-colors hover:text-foreground"
					aria-pressed={soundPreferences.enabled}
					onclick={() => soundPreferences.setEnabled(!soundPreferences.enabled)}
				>
					{#if soundPreferences.enabled}<Volume2 class="size-3.5" />{:else}<VolumeX
							class="size-3.5"
						/>{/if}
					Sound
				</button>
				<button
					type="button"
					class="focus-ring inline-flex min-h-11 items-center rounded-md transition-colors hover:text-foreground"
					onclick={openTelemetryPreferences}
				>
					Cookie preferences
				</button>
				<a
					class="focus-ring inline-flex min-h-11 items-center rounded-md transition-colors hover:text-foreground"
					href={resolve('privacy')}>Privacy</a
				>
				<a
					class="focus-ring inline-flex min-h-11 items-center rounded-md transition-colors hover:text-foreground"
					href={resolve('terms')}>Terms</a
				>
				<a
					class="focus-ring inline-flex min-h-11 items-center rounded-md transition-colors hover:text-foreground"
					href={resolve('refunds')}>Refunds</a
				>
				<a
					class="focus-ring inline-flex min-h-11 items-center rounded-md transition-colors hover:text-foreground"
					href={resolve('trust')}>Your data</a
				>
			</span>
		</div>
	</div>
</footer>

<style>
	.marketing-footer {
		margin-top: 64px;
		background: var(--marketing-section);
		border-top: 1px solid var(--border);
	}
	.footer-sendoff {
		position: relative;
		display: grid;
		grid-template-columns: 1fr 1fr;
		align-items: center;
		min-height: 300px;
		padding-block: 56px;
	}
	.sendoff-copy {
		position: relative;
		z-index: 1;
	}
	.sendoff-copy h2 {
		font-size: clamp(32px, 4vw, 56px);
		letter-spacing: -0.035em;
		font-weight: 550;
		line-height: 1.12;
		margin-bottom: 28px;
	}
	.sendoff-copy p {
		margin-top: 12px;
		font-size: 12px;
		color: var(--muted-foreground);
	}
	/* On phones the copy takes the full width and the plane flies below it. */
	@media (max-width: 640px) {
		.footer-sendoff {
			grid-template-columns: minmax(0, 1fr);
			padding-bottom: 0;
		}
		.sendoff-copy h2 {
			font-size: clamp(28px, 8.4vw, 36px);
		}
		.sendoff-copy p {
			white-space: nowrap;
		}
		.paper-plane {
			position: relative;
			right: auto;
			bottom: auto;
			justify-self: end;
			width: min(78%, 360px);
			margin-top: -12px;
			margin-bottom: -16px;
		}
	}
	.paper-plane {
		position: absolute;
		width: min(54%, 660px);
		height: auto;
		right: -8px;
		bottom: -64px;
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
		padding-top: 88px;
	}
	.footer-links :global(.text-muted-foreground) {
		color: color-mix(in oklch, var(--marketing-mint-ink) 80%, var(--marketing-mint));
	}

	.footer-main {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 32px 24px;
		padding-block: 40px 32px;
	}
	.footer-brand {
		grid-column: 1 / -1;
	}
	@media (min-width: 640px) {
		.footer-main {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@media (min-width: 1024px) {
		.footer-main {
			grid-template-columns: 1.6fr repeat(3, minmax(0, 1fr));
			padding-block: 48px 40px;
		}
		.footer-brand {
			grid-column: auto;
		}
	}

	/* Each row is exactly one link tall, so neighbouring hit areas never overlap. */
	.footer-nav li {
		display: flex;
	}
	.footer-nav a {
		min-height: 32px;
	}
	@media (pointer: coarse), (max-width: 640px) {
		.footer-nav a {
			min-height: 44px;
		}
	}

	.footer-extras {
		display: grid;
		gap: 20px;
		padding-block: 24px 32px;
		border-top: 1px solid color-mix(in oklch, var(--marketing-mint-ink) 14%, transparent);
	}
	.footer-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 20px;
	}
	.footer-row h2 {
		flex: 0 0 100%;
	}
	@media (min-width: 1024px) {
		.footer-row h2 {
			flex: 0 0 9.5rem;
		}
	}

	.community-discord {
		background: var(--marketing-mint-ink);
		color: var(--marketing-mint);
	}
	.community-discord:hover {
		background: color-mix(in oklch, var(--marketing-mint-ink) 86%, var(--marketing-mint));
	}
	.footer-links :global(.community-github) {
		border-color: color-mix(in oklch, var(--marketing-mint-ink) 28%, transparent);
	}
	.footer-links :global(.community-github:hover) {
		background: color-mix(in oklch, var(--marketing-mint-ink) 8%, transparent);
	}
	.social-link {
		width: 44px;
		height: 44px;
	}
	.social-link:hover {
		background: color-mix(in oklch, var(--marketing-mint-ink) 8%, transparent);
	}

	/* Named links, not bare marks, so the row reads as guides rather than social profiles. */
	.platform-guides {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 6px;
		flex: 1 1 0;
		min-width: 0;
	}
	.platform-guides a {
		display: inline-flex;
		min-height: 44px;
		align-items: center;
		gap: 8px;
		border-radius: 6px;
		padding-inline: 10px;
		color: var(--marketing-mint-ink);
		font-size: 14px;
		text-decoration: underline;
		text-decoration-color: color-mix(in oklch, var(--marketing-mint-ink) 30%, transparent);
		text-underline-offset: 4px;
		transition: background-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	@media (hover: hover) and (pointer: fine) {
		.platform-guides a:hover {
			background: color-mix(in oklch, var(--marketing-mint-ink) 8%, transparent);
		}
	}
	@media (max-width: 640px) {
		.platform-guides {
			display: grid;
			flex-basis: 100%;
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
