<script lang="ts">
	import { ArrowUpRight, BookOpen, Mail, MessageCircle, ShieldAlert } from '@lucide/svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';
	import {
		supportMailUrl,
		supportEmail,
		discordCommunityUrl,
		docsUrl,
		githubUrl,
		selfHostingDocsUrl
	} from '../_marketing';

	const securityEmail = 'openpost+security@rgo.pt';
	// One card per need, so the best channel is the first thing a visitor sees.
	const channels = [
		{
			id: 'community',
			need: 'A question, an idea, or a bug',
			title: 'Ask on Discord.',
			icon: MessageCircle,
			tone: 'lilac',
			detail:
				'Share what you’re making, swap ideas, and ask the community about using OpenPost. Tell us what you expected and what happened.',
			link: { label: 'Join us on Discord', href: discordCommunityUrl }
		},
		{
			id: 'email',
			need: 'Your account or billing',
			title: 'Email us directly.',
			icon: Mail,
			tone: 'mint',
			detail:
				'For help with your account, your plan, or billing. Tell us what you need and include the email you use for OpenPost.',
			link: { label: supportEmail, href: supportMailUrl }
		},
		{
			id: 'security',
			need: 'A security issue',
			title: 'Tell us privately.',
			icon: ShieldAlert,
			tone: 'plain',
			detail:
				'Email what happened, how to reproduce it, and the version you’re using. Please keep vulnerability reports out of public issues.',
			link: { label: securityEmail, href: `mailto:${securityEmail}` },
			secondary: {
				label: 'Read the security policy',
				href: `${githubUrl}/blob/main/.github/SECURITY.md`
			}
		},
		{
			id: 'docs',
			need: 'Self-hosting or a walkthrough',
			title: 'Start with the docs.',
			icon: BookOpen,
			tone: 'plain',
			detail:
				'The self-hosting guide covers installing and running your own server. The help centre covers your first post, editing images and videos, and planning your schedule.',
			link: { label: 'Self-hosting guide', href: selfHostingDocsUrl },
			secondary: { label: 'Open the help centre', href: docsUrl }
		}
	] as const;
</script>

<section class="contact marketing-shell">
	<PageHero
		align="center"
		lead="A question, an idea, or something not working? Here’s the best place for each."
	>
		{#snippet title()}Let’s <HeroAccent>talk.</HeroAccent>{/snippet}
	</PageHero>
	<div class="contact-options">
		{#each channels as channel, index (channel.id)}
			<section
				class="channel"
				data-tone={channel.tone}
				aria-labelledby={`${channel.id}-title`}
				use:reveal={{ delay: (index % 2) * STAGGER_MS }}
			>
				<div class="channel-top">
					<channel.icon size={24} strokeWidth={1.6} aria-hidden="true" />
					<span class="need">{channel.need}</span>
				</div>
				<h2 id={`${channel.id}-title`}>{channel.title}</h2>
				<p>{channel.detail}</p>
				<div class="channel-links">
					<a
						href={channel.link.href}
						class="focus-ring primary-link"
						data-sveltekit-reload={channel.link.href.startsWith('https://openpo.st')
							? ''
							: undefined}>{channel.link.label}<ArrowUpRight size={20} aria-hidden="true" /></a
					>
					{#if 'secondary' in channel}
						<a
							href={channel.secondary.href}
							class="focus-ring"
							data-sveltekit-reload={channel.secondary.href.startsWith('https://openpo.st')
								? ''
								: undefined}
							>{channel.secondary.label}<ArrowUpRight size={16} aria-hidden="true" /></a
						>
					{/if}
				</div>
			</section>
		{/each}
	</div>
</section>

<style>
	.contact {
		padding-bottom: clamp(4rem, 8vw, 6rem);
	}
	.contact-options {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 20px;
	}
	.channel {
		display: flex;
		flex-direction: column;
		min-width: 0;
		border: 1px solid var(--border);
		border-radius: 20px;
		padding: clamp(24px, 4vw, 44px);
		background: var(--card);
		overflow-wrap: break-word;
	}
	.channel[data-tone='mint'] {
		border-color: transparent;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.channel[data-tone='lilac'] {
		border-color: transparent;
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.channel-top {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.channel-top > :global(svg) {
		flex-shrink: 0;
	}
	.need {
		font-size: 0.875rem;
		font-weight: 600;
		letter-spacing: 0.01em;
	}
	.channel[data-tone='plain'] .channel-top {
		color: var(--muted-foreground);
	}
	.channel[data-tone='plain'] .channel-top > :global(svg) {
		color: var(--primary);
	}
	h2 {
		font-size: clamp(min(1.625rem, 13.5vw), 2.6vw, 2.125rem);
		line-height: 1.15;
		font-weight: 550;
		letter-spacing: -0.03em;
		margin-top: 24px;
	}
	p {
		margin-top: 14px;
		font-size: 1.0625rem;
		line-height: 1.65;
		max-width: 52ch;
	}
	.channel[data-tone='plain'] p {
		color: var(--muted-foreground);
	}
	.channel-links {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 24px;
		margin-top: auto;
		padding-top: 20px;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		max-width: 100%;
		min-height: 44px;
		padding-block: 4px;
		font-size: 0.9375rem;
		text-decoration: underline;
		text-underline-offset: 5px;
		border-radius: 4px;
		overflow-wrap: anywhere;
	}
	.primary-link {
		font-size: 1.125rem;
		font-weight: 600;
	}
	a :global(svg) {
		flex-shrink: 0;
	}
	@media (max-width: 23rem) {
		.channel {
			padding-inline: min(6vw, 1.5rem);
		}
	}
	@media (min-width: 50rem) {
		.contact-options {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
