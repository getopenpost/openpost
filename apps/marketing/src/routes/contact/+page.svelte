<script lang="ts">
	import { ArrowUpRight, Mail, MessageCircle } from '@lucide/svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import { reveal } from '../_components/motion/reveal';
	import { supportMailUrl, supportEmail, discordCommunityUrl, docsUrl } from '../_marketing';
</script>

<section class="contact marketing-shell">
	<PageHero align="center">
		{#snippet title()}Let’s <HeroAccent>talk.</HeroAccent>{/snippet}
		{#snippet lead()}<p>
				A question, an idea, or something not working?<br />We’d like to hear from you.
			</p>{/snippet}
	</PageHero>
	<div class="contact-options" use:reveal>
		<section class="email">
			<Mail size={28} />
			<h2>Ask us directly.</h2>
			<p>
				For product questions, help with your account, or billing. Tell us what you need and include
				the email you use for OpenPost.
			</p>
			<a href={supportMailUrl} class="focus-ring">{supportEmail}<ArrowUpRight size={20} /></a><small
				>Please leave out passwords and payment-card details.</small
			>
		</section>
		<section class="community">
			<MessageCircle size={28} />
			<h2>Join the conversation.</h2>
			<p>Share what you’re making, swap ideas, and ask the community about using OpenPost.</p>
			<a href={discordCommunityUrl} class="focus-ring"
				>Join us on Discord <ArrowUpRight size={20} /></a
			>
		</section>
	</div>
	<div class="contact-more" use:reveal>
		<div>
			<h2>Looking for a walkthrough?</h2>
			<p>
				The help centre covers your first post, editing images and videos, and planning your
				schedule.
			</p>
			<a href={docsUrl} class="focus-ring" data-sveltekit-reload
				>Open the help centre <ArrowUpRight size={16} /></a
			>
		</div>
		<p class="security-line">
			Found a security issue? Report it privately to
			<a href="mailto:openpost+security@rgo.pt" class="focus-ring"
				>openpost+security@rgo.pt <ArrowUpRight size={14} /></a
			>
		</p>
	</div>
</section>

<style>
	.contact {
		padding-bottom: 72px;
	}
	.contact-options {
		display: grid;
		gap: 24px;
	}
	.contact-options section {
		border-radius: 16px;
		padding: clamp(24px, 4vw, 48px);
	}
	.email {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.community {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	h2 {
		font-size: 32px;
		line-height: 1.2;
		font-weight: 550;
		letter-spacing: -0.025em;
		margin-top: 28px;
	}
	.contact-options p,
	.contact-more p {
		margin-top: 20px;
		line-height: 1.75;
		max-width: 58ch;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		min-height: 44px;
		margin-top: 20px;
		text-decoration: underline;
		text-underline-offset: 5px;
		border-radius: 4px;
		overflow-wrap: anywhere;
	}
	a :global(svg) {
		flex-shrink: 0;
	}
	small {
		display: block;
		margin-top: 12px;
		font-size: 13px;
		line-height: 1.6;
	}
	.contact-more {
		display: grid;
		gap: 40px;
		margin-top: 64px;
	}
	.contact-more h2 {
		font-size: 24px;
		margin-top: 0;
	}
	.contact-more p {
		color: var(--muted-foreground);
	}
	.contact-more a {
		font-size: 14px;
	}
	@media (min-width: 800px) {
		.contact-options {
			grid-template-columns: 1fr 1fr;
		}
	}
</style>
