<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import PricingShowcase from '../_components/PricingShowcase.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import ThemeImage from '../_components/ThemeImage.svelte';
	import { reveal } from '../_components/motion/reveal';
	import { resolve } from '$app/paths';
	import { planCatalog, selfHostedDeployment } from '@openpost/plan-catalog';
	import {
		billingSettingsUrl,
		faqs,
		managedAccessSummary,
		managedPaymentExpectation
	} from '../_marketing';
	import { socialProofQuotes } from '../_social-proof';

	const pricingFaqs = faqs.filter((faq) => faq.category === 'billing');
	const plans = planCatalog.plans;
	type Plan = (typeof plans)[number];
	const count = (value: number) => value.toLocaleString('en-US');
	const gigabytes = (bytes: number) => `${bytes / 1_000_000_000} GB`;
	// A real table, so the plain-text copy of this page that assistants read keeps one row per limit.
	const limitRows = [
		{ label: 'Included workspaces', value: (p: Plan) => count(p.limits.workspaces) },
		{ label: 'People, including you', value: (p: Plan) => count(p.limits.team_members) },
		{ label: 'Social accounts', value: (p: Plan) => count(p.limits.social_accounts) },
		{
			label: 'Scheduled posts / month',
			value: (p: Plan) => count(p.limits.scheduled_posts_monthly)
		},
		{ label: 'Media storage', value: (p: Plan) => gigabytes(p.limits.media_bytes_stored) },
		{
			label: 'Media uploads / month',
			value: (p: Plan) => gigabytes(p.limits.media_bytes_uploaded_monthly)
		}
	];
	// A quote about the whole workspace, not the one the home page opens with.
	const proof =
		socialProofQuotes.find((item) => item.author === 'Marius Bogdan Lixandru') ??
		socialProofQuotes[1];
	const softwareFee = `$${selfHostedDeployment.software_fee_usd}`;
</script>

<div class="marketing-shell">
	<PageHero align="center" lead={managedAccessSummary}>
		{#snippet title()}Simple pricing.<br /><HeroAccent>Every feature.</HeroAccent>{/snippet}
	</PageHero>
</div>

<section id="plans" class="plans-section marketing-shell" aria-labelledby="plans-title">
	<PricingShowcase headingId="plans-title" />
</section>

<section class="workspace-section section-pad border-t" aria-labelledby="workspace-title">
	<div class="marketing-shell">
		<div class="section-head section-head--center" use:reveal>
			<h2 id="workspace-title" class="section-heading">Every plan gets the whole workspace</h2>
			<p class="section-lead">
				Solo gets the same composer, calendar, editors and inbox as Agency.
			</p>
		</div>
		<figure class="workspace-shot marketing-frame" use:reveal={{ kind: 'zoom' }}>
			<ThemeImage
				lightSrc="/assets/screenshots/main-light.webp"
				darkSrc="/assets/screenshots/main-dark.webp"
				lightSrcset="/assets/screenshots/main-light-768.webp 768w, /assets/screenshots/main-light-1536.webp 1536w, /assets/screenshots/main-light.webp 2880w"
				darkSrcset="/assets/screenshots/main-dark-768.webp 768w, /assets/screenshots/main-dark-1536.webp 1536w, /assets/screenshots/main-dark.webp 2880w"
				sizes="(max-width: 47.99rem) 1100px, (max-width: 80rem) 100vw, 1248px"
				width={2880}
				height={1920}
				alt="OpenPost composer with a draft for several channels, the post preview, and the sidebar with posts, inbox, analytics, studio, media and automations"
			/>
		</figure>
	</div>
</section>

<section class="limits-section section-pad border-t" aria-labelledby="limits-title">
	<div id="limits" class="marketing-shell limits-grid scroll-mt-20">
		<div use:reveal>
			<h2 id="limits-title" class="block-title">Limits in each workspace</h2>
			<p class="block-lead">
				Every workspace gets the same room. Bigger plans add workspaces and people.
			</p>
			<table class="limits-table">
				<caption class="sr-only">Limits by plan</caption>
				<thead>
					<tr>
						<th scope="col"><span class="sr-only">Limit</span></th>
						{#each plans as plan (plan.id)}
							<th scope="col">{plan.name}</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each limitRows as row (row.label)}
						<tr>
							<th scope="row">{row.label}</th>
							{#each plans as plan (plan.id)}
								<td>{row.value(plan)}</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<div class="purchase-details-list">
			<details class="purchase-details">
				<summary class="focus-ring">How usage is counted</summary>
				<div>
					<p>
						Each workspace has separate limits. One social account is one connected profile or page.
					</p>
					<p>
						A post counts once, including all threads and destinations. Monthly allowances reset by
						calendar month in UTC, including on yearly plans.
					</p>
					<p>
						AI writing and alt text have no separate charge. Provider limits, including the monthly
						X budget, appear in Plan &amp; usage. Reaching a limit pauses that action without an
						overage bill.
					</p>
				</div>
			</details>
			<details class="purchase-details">
				<summary class="focus-ring">Trial and billing details</summary>
				<div>
					<p>
						{managedPaymentExpectation} OpenPost shows the renewal date and price before you start. Cancel
						or manage your plan in
						<a class="focus-ring" href={billingSettingsUrl}>Billing settings</a> before renewal.
					</p>
					<p>
						Prices are in USD before tax. Paddle is the Merchant of Record and calculates tax at
						checkout.

						<a class="focus-ring" href={resolve('/refunds')}>Refund policy</a>
						·
						<a class="focus-ring" href={resolve('/terms')}>Billing terms</a>
					</p>
				</div>
			</details>
		</div>
	</div>
</section>

<section class="quote-section marketing-shell" aria-label="What people say">
	<figure class="proof" use:reveal>
		<blockquote cite={proof.sourceUrl}><p>“{proof.quote}”</p></blockquote>
		<figcaption>
			{proof.author},
			<a class="focus-ring" href={proof.sourceUrl}>{proof.context}</a>
		</figcaption>
	</figure>
</section>

<section class="self-hosted-section marketing-shell" aria-label="Self-hosted deployment">
	<div class="self-hosted-panel" use:reveal>
		<div class="self-hosted-copy">
			<p class="self-hosted-price">{softwareFee}</p>
			<h2>Prefer to run it yourself?</h2>
			<p>
				Self-hosting has <strong>no software fee</strong>. The official image runs in one container
				with PostgreSQL included.
			</p>
			<a
				class="focus-ring marketing-link"
				href="https://openpo.st/docs/self-hosting"
				data-sveltekit-reload
				>Review self-hosting <ArrowRight aria-hidden="true" class="size-4" /></a
			>
		</div>
		<div class="self-hosted-costs">
			<h3>What you pay for</h3>
			<ul>
				<li>Your infrastructure: a server, VPS or NAS</li>
				<li>Provider API use, such as the X API</li>
				<li>Your time to install, update and back it up</li>
			</ul>
		</div>
	</div>
</section>

<section class="purchase-faq section-pad border-t" aria-labelledby="purchase-faq-title">
	<div class="marketing-shell faq-grid" use:reveal>
		<h2 id="purchase-faq-title">A few things to know.</h2>
		<div class="faq-list">
			{#each pricingFaqs as item (item.id)}
				<details>
					<summary class="focus-ring">{item.question}<span aria-hidden="true">+</span></summary>
					<p>{item.answer}</p>
				</details>
			{/each}
		</div>
	</div>
</section>

<style>
	.plans-section {
		padding-bottom: clamp(4rem, 7vw, 6rem);
		scroll-margin-top: 5rem;
	}
	.workspace-shot {
		overflow: hidden;
		aspect-ratio: 1440 / 860;
	}
	.workspace-shot :global(img) {
		display: block;
		width: 100%;
		height: auto;
	}
	.limits-grid {
		display: grid;
		gap: 2.5rem;
	}
	.block-title,
	.faq-grid h2 {
		font-size: clamp(1.5rem, 2.5vw, 2rem);
		font-weight: 600;
		letter-spacing: -0.025em;
		line-height: 1.2;
	}
	.block-lead {
		margin-top: 0.75rem;
		color: var(--muted-foreground);
		font-size: 1.0625rem;
		line-height: 1.6;
	}
	.limits-table {
		width: 100%;
		margin-top: 1.5rem;
		border-collapse: collapse;
		font-size: 1rem;
	}
	.limits-table th,
	.limits-table td {
		padding: 0.875rem 0 0.875rem 1rem;
		border-bottom: 1px solid var(--border);
		text-align: end;
	}
	.limits-table th:first-child {
		padding-inline-start: 0;
		text-align: start;
	}
	.limits-table thead th {
		color: var(--muted-foreground);
		font-size: 0.875rem;
		font-weight: 500;
	}
	.limits-table tbody th {
		font-weight: 400;
	}
	.limits-table td {
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.purchase-details-list {
		align-self: start;
		border-top: 1px solid var(--border);
	}
	.purchase-details {
		border-bottom: 1px solid var(--border);
	}
	.purchase-details summary {
		min-height: 3.5rem;
		padding-block: 1rem;
		cursor: pointer;
		font-size: 1rem;
		font-weight: 600;
	}
	.purchase-details > div {
		display: grid;
		gap: 0.75rem;
		padding-bottom: 1.5rem;
		color: var(--muted-foreground);
		font-size: 1rem;
		line-height: 1.7;
	}
	.purchase-details a,
	.proof a {
		color: var(--foreground);
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
	.quote-section {
		padding-block: clamp(1rem, 3vw, 2rem) clamp(3rem, 6vw, 5rem);
	}
	.proof {
		max-width: 52rem;
		margin-inline: auto;
		text-align: center;
	}
	.proof blockquote p {
		font-size: clamp(1.25rem, 2.2vw, 1.75rem);
		font-weight: 500;
		letter-spacing: -0.015em;
		line-height: 1.4;
		text-wrap: balance;
	}
	.proof figcaption {
		margin-top: 1rem;
		color: var(--muted-foreground);
		font-size: 0.9375rem;
	}
	.self-hosted-section {
		padding-bottom: clamp(4rem, 7vw, 6rem);
	}
	.self-hosted-panel {
		display: grid;
		gap: 2rem;
		padding: clamp(1.5rem, 4vw, 3rem);
		border-radius: 1.5rem;
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.self-hosted-price {
		font-size: clamp(3rem, 6vw, 4.5rem);
		font-weight: 650;
		letter-spacing: -0.04em;
		line-height: 1;
	}
	.self-hosted-copy h2 {
		margin-top: 0.75rem;
		font-size: clamp(1.5rem, 2.5vw, 2rem);
		font-weight: 600;
		letter-spacing: -0.025em;
		line-height: 1.2;
	}
	.self-hosted-copy p:not(.self-hosted-price) {
		max-width: 52ch;
		margin-block: 0.75rem 0.5rem;
		font-size: 1.0625rem;
		line-height: 1.6;
	}
	.self-hosted-costs {
		align-self: center;
		padding: 1.25rem 1.5rem;
		border-radius: 1rem;
		background: color-mix(in oklch, var(--marketing-lilac-ink) 8%, transparent);
	}
	.self-hosted-costs h3 {
		font-size: 1rem;
		font-weight: 650;
	}
	.self-hosted-costs ul {
		display: grid;
		gap: 0.5rem;
		margin-top: 0.75rem;
		padding-left: 1.125rem;
		list-style: disc;
		font-size: 1rem;
		line-height: 1.5;
	}
	.faq-grid {
		display: grid;
		gap: 2rem;
	}
	.faq-list {
		border-top: 1px solid var(--border);
	}
	.faq-list details {
		border-bottom: 1px solid var(--border);
	}
	.faq-list summary {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 1rem;
		min-height: 3.75rem;
		padding-block: 1rem;
		cursor: pointer;
		font-weight: 550;
		list-style: none;
	}
	.faq-list details[open] summary span {
		transform: rotate(45deg);
	}
	.faq-list p {
		max-width: 65ch;
		padding-bottom: 1.5rem;
		color: var(--muted-foreground);
		font-size: 1rem;
		line-height: 1.7;
	}
	@media (max-width: 47.99rem) {
		.plans-section {
			padding-top: 0.5rem;
		}
		/* A tighter crop keeps the composer text readable on a phone. */
		.workspace-shot {
			aspect-ratio: 4 / 5;
		}
		.workspace-shot :global(img) {
			width: 300%;
			max-width: none;
			margin-left: -52%;
		}
	}
	@media (min-width: 48rem) {
		.limits-grid,
		.faq-grid {
			grid-template-columns: 1fr 1.4fr;
			gap: 4rem;
		}
		.self-hosted-panel {
			grid-template-columns: 1.4fr 1fr;
			align-items: center;
		}
	}
</style>
