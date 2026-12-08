<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		LockKeyhole,
		UserRoundCheck,
		ShieldCheck,
		ArrowUpRight,
		ArrowRight
	} from '@lucide/svelte';
	import { Button } from '@openpost/ui/components/button';
	import { formatLegalDate, securityAssurance } from '@openpost/legal-policy';
	import { githubUrl, managedSignupUrl, managedTrialNote } from '../_marketing';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import ProductScreenshot from '../_components/ProductScreenshot.svelte';
	import { reveal } from '../_components/motion/reveal';

	const protections = [
		{
			title: 'Protect your sign-in',
			icon: UserRoundCheck,
			detail:
				'Add a passkey or two-factor authentication. Review your active sessions and sign out a device you no longer use.'
		},
		{
			title: 'Keep account keys private',
			icon: LockKeyhole,
			detail:
				'OpenPost encrypts the credentials saved for your connected social accounts. Your password is hashed before it is stored.'
		},
		{
			title: 'Choose who has access',
			icon: ShieldCheck,
			detail:
				'Use separate workspaces and member roles. Remove access for people and connected tools when they no longer need it.'
		}
	];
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
			><a class="focus-ring" href="https://openpo.st/docs/guides/workspaces" data-sveltekit-reload
				>Protect your account <ArrowUpRight size={16} /></a
			><a class="focus-ring" href={resolve('trust')}>See how we handle your data</a>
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
<section class="marketing-shell protections" aria-label="Account protections" use:reveal>
	{#each protections as protection (protection.title)}<article>
			<protection.icon size={26} strokeWidth={1.5} />
			<h2>{protection.title}</h2>
			<p>{protection.detail}</p>
		</article>{/each}
</section>
<figure class="marketing-shell accounts-shot" use:reveal>
	<div class="accounts-frame">
		<ProductScreenshot
			lightSrc="/assets/screenshots/accounts-light.webp"
			darkSrc="/assets/screenshots/accounts-dark.webp"
			alt="The OpenPost Accounts page listing connected LinkedIn, Threads, X, YouTube, Mastodon and Bluesky accounts"
			label="Connected accounts"
		/>
	</div>
	<figcaption>
		Your connected accounts in one list. OpenPost encrypts the credentials saved for each one.
	</figcaption>
</figure>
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
	<article class="report">
		<h2>Tell us privately.</h2>
		<p>
			Email what happened, how to reproduce it, and the version you’re using. Please keep
			vulnerability reports out of public issues.
		</p>

		<a class="focus-ring" href="mailto:openpost+security@rgo.pt">
			openpost+security@rgo.pt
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
		font-size: 14px;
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
		font-size: 14px;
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
	.protections {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 48px;
		padding-block: 32px 64px;
	}
	.protections h2 {
		font-size: 23px;
		margin-block: 24px 12px;
	}
	.trial-note {
		flex-basis: 100%;
		font-size: 12px;
		color: var(--muted-foreground);
		line-height: 1.5;
	}
	.accounts-shot {
		padding-block: 0 64px;
	}
	.accounts-frame {
		padding: clamp(16px, 3vw, 40px);
		border-radius: 16px;
		background: var(--marketing-blue);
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
		font-size: 14px;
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
	@media (max-width: 900px) {
		.technical-details {
			grid-template-columns: minmax(0, 1fr);
			gap: 36px;
		}
		.protections {
			gap: 28px;
		}
	}
	@media (max-width: 600px) {
		.protections,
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
