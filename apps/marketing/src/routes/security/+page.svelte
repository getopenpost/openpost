<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		LockKeyhole,
		UserRoundCheck,
		ShieldCheck,
		ArrowUpRight,
		ArrowRight,
		Database,
		KeyRound,
		Code,
		Bug
	} from '@lucide/svelte';
	import { Button } from '@openpost/ui/components/button';
	import { formatLegalDate, securityAssurance } from '@openpost/legal-policy';
	import { githubUrl, managedSignupUrl, managedTrialNote } from '../_marketing';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import ThemeImage from '../_components/ThemeImage.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';

	const securityEmail = 'openpost+security@rgo.pt';
	// The four things a buyer checks first. Each fact appears once on the page: the cards hold the
	// summary, and "Controls you have" adds only what the cards do not say.
	const checks = [
		{
			title: 'Where your data lives',
			icon: Database,
			detail:
				'On OpenPost Cloud, the managed service stores your posts and media. Self-host, and both stay on infrastructure you operate.',
			link: { label: 'See how we handle your data', href: resolve('trust') }
		},
		{
			title: 'How sign-in is protected',
			icon: KeyRound,
			detail:
				'Passwords are hashed before they are stored. Add a passkey or two-factor authentication, and sign out devices you no longer use.',
			link: { label: 'See the controls you have', href: '#controls' }
		},
		{
			title: 'Open source, self-hostable',
			icon: Code,
			detail:
				'Every control on this page links to the source code behind it. You can read it, and run OpenPost on your own servers.',
			link: { label: 'Read the source on GitHub', href: githubUrl }
		},
		{
			title: 'Report a vulnerability',
			icon: Bug,
			detail:
				'Email us privately with the details. Please keep vulnerability reports out of public issues.',
			link: { label: securityEmail, href: `mailto:${securityEmail}` }
		}
	];
	const protections: {
		title: string;
		icon: typeof UserRoundCheck;
		detail: string;
		link?: { label: string; href: string };
	}[] = [
		{
			title: 'Review your sessions',
			icon: UserRoundCheck,
			detail: 'Check which devices are signed in to your account.',
			link: { label: 'Protect your account', href: 'https://openpo.st/docs/guides/workspaces' }
		},
		{
			title: 'Keep account keys private',
			icon: LockKeyhole,
			detail: 'OpenPost encrypts the credentials saved for your connected social accounts.'
		},
		{
			title: 'Choose who has access',
			icon: ShieldCheck,
			detail:
				'Use separate workspaces and member roles. Remove access for people and connected tools when they no longer need it.'
		}
	];

	// The Accounts capture (2880x1920) cut to its heading and the first two whole columns of
	// connected accounts, so the text stays readable beside the controls.
	const accountsCrop = { x: 0.22, y: 0.03, w: 0.482, h: 0.336, width: 2880, height: 1920 };
	const accountsCropStyle = [
		`--ar: ${(accountsCrop.w * accountsCrop.width) / (accountsCrop.h * accountsCrop.height)}`,
		`--zoom: ${1 / accountsCrop.w}`,
		`--x: ${accountsCrop.x}`,
		`--y: ${accountsCrop.y}`
	].join('; ');
</script>

<div class="marketing-shell">
	<PageHero align="start">
		{#snippet title()}Your accounts.<br /><HeroAccent>Your control.</HeroAccent>{/snippet}
		{#snippet lead()}
			Your business depends on the accounts you connect. Here’s how OpenPost protects them, and the
			controls you have.
		{/snippet}
		{#snippet actions()}
			<Button href={managedSignupUrl} size="lg"
				>Start your free trial <ArrowRight data-icon="inline-end" /></Button
			>
			<p class="trial-note">{managedTrialNote}</p>
		{/snippet}
		{#snippet aside()}
			<aside class="security-note">
				<ShieldCheck size={40} strokeWidth={1.3} />
				<h2>A clear account of our practices.</h2>
				<p>{securityAssurance.assurance_boundary.statement}</p>
				<small>Reviewed {formatLegalDate(securityAssurance.reviewed_on)}.</small>
			</aside>
		{/snippet}
	</PageHero>
</div>
<section class="marketing-shell checks" aria-label="Security at a glance">
	{#each checks as check, index (check.title)}<article use:reveal={{ delay: index * STAGGER_MS }}>
			<check.icon size={24} strokeWidth={1.5} aria-hidden="true" />
			<h2>{check.title}</h2>
			<p>{check.detail}</p>
			<a class="focus-ring" href={check.link.href}
				>{check.link.label}
				{#if check.link.href.startsWith('/') || check.link.href.startsWith('#')}<ArrowRight
						size={15}
						aria-hidden="true"
					/>{:else}<ArrowUpRight size={15} aria-hidden="true" />{/if}</a
			>
		</article>{/each}
</section>
<section
	id="controls"
	class="marketing-shell protections"
	aria-labelledby="protections-title"
	use:reveal
>
	<div class="protections-list">
		<h2 id="protections-title" class="protections-title">Controls you have.</h2>
		{#each protections as protection (protection.title)}<article>
				<protection.icon size={22} strokeWidth={1.5} aria-hidden="true" />
				<div>
					<h3>{protection.title}</h3>
					<p>{protection.detail}</p>
					{#if protection.link}<a
							class="focus-ring"
							href={protection.link.href}
							data-sveltekit-reload
							>{protection.link.label} <ArrowUpRight size={15} aria-hidden="true" /></a
						>{/if}
				</div>
			</article>{/each}
	</div>
	<figure class="accounts-shot">
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div
			class="accounts-frame focus-ring"
			role="region"
			aria-label="Accounts screenshot"
			tabindex="0"
		>
			<div class="crop" style={accountsCropStyle}>
				<ThemeImage
					lightSrc="/assets/screenshots/accounts-light.webp"
					darkSrc="/assets/screenshots/accounts-dark.webp"
					alt="The OpenPost Accounts page listing connected LinkedIn, Threads, YouTube and Mastodon accounts"
					width={accountsCrop.width}
					height={accountsCrop.height}
					loading="lazy"
				/>
			</div>
		</div>
		<figcaption>The Accounts page: every connected account in one list.</figcaption>
	</figure>
</section>
<section class="technical-details marketing-shell" use:reveal>
	<div class="details-heading">
		<h2>How protection works.</h2>
		<p>
			The full details are here when you need them. Each control links to the source code behind it.
		</p>
	</div>
	<div>
		{#each securityAssurance.control_matrix as control (control.id)}
			<details>
				<summary>{control.control}</summary>
				<dl>
					<div>
						<dt>In OpenPost</dt>
						<dd>{control.application}</dd>
					</div>
					<div>
						<dt>On OpenPost Cloud</dt>
						<dd>{control.managed_service}</dd>
					</div>
					<div>
						<dt>Your part</dt>
						<dd>{control.customer_or_provider}</dd>
					</div>
					<div>
						<dt>If you self-host</dt>
						<dd>{control.self_hosted_operator}</dd>
					</div>
				</dl>
				<div class="evidence">
					{#each control.evidence as source (source)}<a
							class="focus-ring"
							href={`${githubUrl}/blob/main/${source}`}
							target="_blank"
							rel="noreferrer">View {source.split('/').at(-1)} <ArrowUpRight size={14} /></a
						>{/each}
				</div>
			</details>
		{/each}
	</div>
</section>
<section class="security-bottom marketing-shell" use:reveal>
	<article>
		<h2>Our public record.</h2>
		<p>{securityAssurance.incident_history.statement}</p>
		<p>{securityAssurance.incident_history.publication_commitment}</p>
		{#each securityAssurance.incident_history.entries as incident (incident.id)}<div
				class="incident"
			>
				<h3>{incident.summary}</h3>
				<p>{formatLegalDate(incident.date)} · {incident.scope}</p>
				<p>Customer action: {incident.customer_action}</p>
				<p>Status: {incident.remediation_status}</p>
			</div>{/each}
	</article>
	<article class="report" id="report">
		<h2>Tell us privately.</h2>
		<p>
			Email what happened, how to reproduce it, and the version you’re using. Please keep
			vulnerability reports out of public issues.
		</p>

		<a class="focus-ring" href={`mailto:${securityEmail}`}>
			{securityEmail}
			<ArrowUpRight size={17} />
		</a><a class="focus-ring" href={`${githubUrl}/blob/main/.github/SECURITY.md`}>
			Read the security policy
			<ArrowUpRight size={17} />
		</a>
	</article>
</section>

<style>
	a {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		text-decoration: underline;
		text-underline-offset: 4px;
		font-size: 15px;
	}
	.security-note {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
		padding: 32px;
		border-radius: 16px;
	}
	.security-note h2 {
		font-size: 26px;
		margin-block: 28px 16px;
	}
	.security-note p {
		color: inherit;
		font-size: 16px;
	}
	.security-note small {
		display: block;
		margin-top: 20px;
	}
	h2 {
		font-weight: 550;
		line-height: 1.2;
		letter-spacing: -0.025em;
	}
	p,
	dd {
		color: var(--muted-foreground);
		line-height: 1.7;
	}
	.checks {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 20px;
		padding-block: 16px 72px;
	}
	.checks article {
		display: flex;
		flex-direction: column;
		padding: 28px 24px 20px;
		border: 1px solid var(--border);
		border-radius: 16px;
		background: var(--card);
	}
	.checks article > :global(svg) {
		color: var(--primary);
	}
	.checks h2 {
		font-size: 21px;
		margin-block: 20px 10px;
	}
	.checks p {
		font-size: 16px;
		line-height: 1.6;
	}
	.checks a {
		margin-top: auto;
		padding-top: 12px;
		font-weight: 550;
		overflow-wrap: anywhere;
	}
	.protections {
		display: grid;
		grid-template-columns: minmax(0, 0.75fr) minmax(0, 1.25fr);
		align-items: center;
		gap: 40px 64px;
		padding-block: 0 64px;
		scroll-margin-top: 96px;
	}
	.protections-list {
		display: grid;
		gap: 28px;
	}
	.protections-title {
		font-size: clamp(28px, 3vw, 38px);
	}
	.protections article {
		display: grid;
		grid-template-columns: 22px minmax(0, 1fr);
		gap: 16px;
	}
	.protections article > :global(svg) {
		margin-top: 2px;
		color: var(--primary);
	}
	.protections h3 {
		font-size: 19px;
		font-weight: 550;
		margin-bottom: 6px;
	}
	.protections p {
		font-size: 16px;
	}
	.trial-note {
		flex-basis: 100%;
		font-size: 12px;
		color: var(--muted-foreground);
		line-height: 1.5;
	}
	.accounts-shot {
		min-width: 0;
		margin: 0;
	}
	.accounts-frame {
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 14px;
		background: var(--card);
	}
	.crop {
		aspect-ratio: var(--ar);
		overflow: hidden;
	}
	.crop :global(img) {
		display: block;
		width: calc(var(--zoom) * 100%);
		max-width: none;
		height: auto;
		translate: calc(var(--x) * -100%) calc(var(--y) * -100%);
	}
	.accounts-shot figcaption {
		margin-top: 16px;
		font-size: 14px;
		line-height: 1.6;
		color: var(--muted-foreground);
		max-width: 62ch;
	}
	.technical-details {
		display: grid;
		grid-template-columns: minmax(0, 0.65fr) minmax(0, 1fr);
		gap: 80px;
		padding-block: 64px;
		border-block: 1px solid var(--border);
	}
	.details-heading h2,
	.security-bottom h2 {
		font-size: clamp(28px, 3vw, 38px);
		margin-block: 18px;
	}
	details {
		border-bottom: 1px solid var(--border);
	}
	summary {
		cursor: pointer;
		padding-block: 22px;
		font-weight: 550;
	}
	dl {
		display: grid;
		gap: 16px;
		font-size: 16px;
		padding-bottom: 20px;
	}
	dt {
		font-weight: 550;
		margin-bottom: 4px;
	}
	.evidence {
		display: flex;
		flex-wrap: wrap;
		gap: 0 16px;
		padding-bottom: 20px;
		overflow-wrap: anywhere;
	}
	.evidence a {
		font-size: 12px;
	}
	.security-bottom {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 64px;
		padding-block: 64px 16px;
	}
	.security-bottom p + p {
		margin-top: 16px;
	}
	.report {
		padding: 32px;
		background: var(--marketing-lilac);
		border-radius: 16px;
	}
	.report,
	.report p {
		color: var(--marketing-lilac-ink);
	}
	.report a {
		display: flex;
		margin-top: 12px;
		overflow-wrap: anywhere;
	}
	.incident {
		padding-block: 20px;
	}
	@media (max-width: 1100px) {
		.checks {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@media (max-width: 900px) {
		.technical-details {
			grid-template-columns: minmax(0, 1fr);
			gap: 36px;
		}
		.protections {
			grid-template-columns: minmax(0, 1fr);
		}
		/* On phones the capture keeps a readable size and scrolls sideways. */
		.accounts-frame {
			overflow-x: auto;
			overscroll-behavior-x: contain;
		}
		.crop {
			width: 560px;
		}
	}
	@media (max-width: 600px) {
		.checks,
		.security-bottom {
			grid-template-columns: minmax(0, 1fr);
			gap: 36px;
		}
		.security-note,
		.report {
			padding: 24px;
		}
		.technical-details,
		.security-bottom {
			padding-block: 40px;
		}
	}
</style>
