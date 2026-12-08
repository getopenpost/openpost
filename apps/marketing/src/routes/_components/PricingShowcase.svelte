<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import Check from '@lucide/svelte/icons/check';
	import { planCatalog, selfHostedDeployment } from '@openpost/plan-catalog';
	import { Button } from '@openpost/ui/components/button';
	import {
		appUrl,
		billingSettingsUrl,
		managedAccessSummary,
		managedPaymentExpectation
	} from '../_marketing';
	import { socialProofQuotes } from '../_social-proof';
	import AnimatedPrice from './AnimatedPrice.svelte';

	interface Props {
		billingPeriod?: 'monthly' | 'annual';
		/** Id for the visible "Compare plans" heading, so the page section can be labelled by it. */
		headingId?: string;
	}
	let { billingPeriod = $bindable('monthly'), headingId }: Props = $props();
	let selectedPlan = $state(planCatalog.plans[0].id);
	let sameInEveryPlan = $state<HTMLDetailsElement>();
	const plans = planCatalog.plans;
	type Plan = (typeof plans)[number];
	const dollars = (value: number) =>
		`$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
	const planPrice = (plan: Plan) =>
		billingPeriod === 'annual' ? plan.annual_price_usd : plan.monthly_price_usd;
	const renewalPrice = (plan: Plan) =>
		billingPeriod === 'annual'
			? `${dollars(plan.annual_price_usd)} per year`
			: `${dollars(plan.monthly_price_usd)} per month`;
	const billingAnnouncement = $derived(
		`${billingPeriod === 'annual' ? 'Yearly' : 'Monthly'} billing selected. ${plans.map((plan) => `${plan.name}: ${renewalPrice(plan)}`).join('. ')}.`
	);
	const count = (value: number) => value.toLocaleString('en-US');
	const gigabytes = (bytes: number) => `${bytes / 1_000_000_000} GB`;
	const limitRows = [
		{ label: 'Workspaces', value: (p: Plan) => count(p.limits.workspaces) },
		{
			label: 'People per workspace, including you',
			value: (p: Plan) => count(p.limits.team_members)
		},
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
	// Lead with what changes between plans; list everything identical once.
	const differingRows = limitRows.filter((row) => new Set(plans.map(row.value)).size > 1);
	const sharedLimits = limitRows.filter((row) => !differingRows.includes(row));
	const sharedFeatures = [
		'Composer & channel-specific versions',
		'Calendar & scheduling',
		'Image Editor, Video Editor & Recorder',
		'AI writing & image alt text',
		'Media library & reusable templates',
		'Analytics for supported accounts',
		'Comments, replies & supported inboxes',
		'HTTP API, CLI & MCP',
		'No additional usage charges'
	];
	const proof = socialProofQuotes.find((item) => item.author === 'Risa') ?? socialProofQuotes[0];

	onMount(() => {
		// Open in the server HTML so it reads without JavaScript; fold it on narrow screens.
		if (sameInEveryPlan && matchMedia('(max-width: 47.99rem)').matches) {
			sameInEveryPlan.open = false;
		}
	});
</script>

<div class="pricing-showcase">
	<div class="pricing-toolbar">
		<h2 id={headingId}>Compare plans</h2>
		<div class="billing-toggle" aria-label="Billing period">
			<Button
				variant={billingPeriod === 'monthly' ? 'default' : 'ghost'}
				aria-pressed={billingPeriod === 'monthly'}
				onclick={() => (billingPeriod = 'monthly')}>Monthly</Button
			>
			<Button
				variant={billingPeriod === 'annual' ? 'default' : 'ghost'}
				aria-pressed={billingPeriod === 'annual'}
				onclick={() => (billingPeriod = 'annual')}>Yearly <span>2 months free</span></Button
			>
		</div>
	</div>
	<p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{billingAnnouncement}</p>
	<div class="mobile-plan-picker" aria-label="Plan to compare">
		{#each plans as plan (plan.id)}
			<Button
				variant={selectedPlan === plan.id ? 'default' : 'ghost'}
				aria-pressed={selectedPlan === plan.id}
				onclick={() => (selectedPlan = plan.id)}>{plan.name}</Button
			>
		{/each}
	</div>
	<table class="pricing-matrix">
		<caption class="sr-only">Compare Hosted plans</caption>
		<thead>
			<tr>
				<td class="matrix-intro"></td>
				{#each plans as plan (plan.id)}
					<th
						scope="col"
						data-plan-id={plan.id}
						data-active={selectedPlan === plan.id}
						class:featured={plan.featured}
					>
						<h3>{plan.name}</h3>
						<p class="best-for">Best for {plan.best_for}.</p>
						<p class="price-line">
							<AnimatedPrice value={planPrice(plan)} /><span
								>/{billingPeriod === 'annual' ? 'year' : 'month'}</span
							>
						</p>
						<Button
							href={`${appUrl}/register?plan=${plan.id}&billing_period=${billingPeriod}`}
							variant={plan.featured ? 'default' : 'outline'}
							class="plan-button w-full">Start {plan.name}</Button
						>
					</th>
				{/each}
			</tr>
		</thead>
		<tbody>
			<tr class="group-heading"><th colspan="4" scope="rowgroup">What changes by plan</th></tr>
			{#each differingRows as row (row.label)}
				<tr>
					<th scope="row">{row.label}</th>
					{#each plans as plan (plan.id)}
						<td data-active={selectedPlan === plan.id} class:featured={plan.featured}
							>{row.value(plan)}</td
						>
					{/each}
				</tr>
			{/each}
		</tbody>
	</table>
	<div class="reassurance">
		<ul class="assurances">
			<li><Check aria-hidden="true" /><span>{managedAccessSummary}</span></li>
			<li>
				<Check aria-hidden="true" /><span
					>Prefer your own server? <a
						class="focus-ring"
						href={selfHostedDeployment.documentation_url}
						data-sveltekit-reload>Self-host for {dollars(selfHostedDeployment.software_fee_usd)}</a
					></span
				>
			</li>
		</ul>
		<figure class="proof">
			<blockquote cite={proof.sourceUrl}><p>“{proof.excerpt ?? proof.quote}”</p></blockquote>
			<figcaption>
				{proof.author},
				<a class="focus-ring" href={proof.sourceUrl}>{proof.context}</a>
			</figcaption>
		</figure>
	</div>
	<details class="same-plan" open bind:this={sameInEveryPlan}>
		<summary class="focus-ring">Same in every plan</summary>
		<div class="same-plan-body">
			<div>
				<h3>In each workspace</h3>
				<dl>
					{#each sharedLimits as row (row.label)}
						<div>
							<dt>{row.label}</dt>
							<dd>{row.value(plans[0])}</dd>
						</div>
					{/each}
				</dl>
			</div>
			<div>
				<h3>Every feature</h3>
				<ul>
					{#each sharedFeatures as feature (feature)}
						<li><Check aria-hidden="true" />{feature}</li>
					{/each}
				</ul>
			</div>
		</div>
	</details>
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
				AI writing and alt text have no separate charge. Provider limits, including the monthly X
				budget, appear in Plan &amp; usage. Reaching a limit pauses that action without an overage
				bill.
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

				<a class="focus-ring" href={resolve('refunds')}>Refund policy</a>
				·
				<a class="focus-ring" href={resolve('terms')}>Billing terms</a>
			</p>
		</div>
	</details>
</div>

<style>
	.pricing-showcase {
		min-width: 0;
	}
	.pricing-toolbar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 1.5rem;
		padding-bottom: 1.5rem;
	}
	.pricing-toolbar h2 {
		font-size: clamp(1.5rem, 2.5vw, 2rem);
		font-weight: 600;
		line-height: 1.2;
		letter-spacing: -0.025em;
	}
	.billing-toggle,
	.mobile-plan-picker {
		display: flex;
		flex: none;
		gap: 0.25rem;
		padding: 0.25rem;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
	}
	.billing-toggle :global(button) {
		min-height: 2.75rem;
	}
	.billing-toggle span {
		font-size: 0.72rem;
	}
	.mobile-plan-picker {
		display: none;
	}
	.pricing-matrix {
		width: 100%;
		border-collapse: separate;
		border-spacing: 0;
		text-align: left;
		table-layout: fixed;
	}
	.pricing-matrix th,
	.pricing-matrix td {
		padding: 1rem 1.5rem;
		border-bottom: 1px solid var(--border);
		font-size: 1rem;
		vertical-align: middle;
	}
	.pricing-matrix thead :is(th, td) {
		position: sticky;
		top: 4rem;
		z-index: 10;
		width: 22%;
		padding-block: 1.25rem;
		background: var(--background);
		vertical-align: top;
	}
	.pricing-matrix thead .matrix-intro {
		width: 34%;
	}
	/* The featured column reads as one object: one tint from header to last row. */
	.pricing-matrix .featured,
	.pricing-matrix thead .featured {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.pricing-matrix thead .featured {
		border-radius: 1rem 1rem 0 0;
	}
	.pricing-matrix tbody tr:last-child .featured {
		border-radius: 0 0 1rem 1rem;
	}
	.pricing-matrix .featured,
	.pricing-matrix thead .featured .best-for,
	.pricing-matrix thead .featured .price-line > span {
		color: var(--marketing-mint-ink);
	}
	.pricing-matrix tbody .featured {
		border-bottom-color: color-mix(in oklch, var(--marketing-mint-ink) 15%, transparent);
	}
	/* Outline plan buttons keep a visible edge and readable text on the dark canvas. */
	:global(.dark) .pricing-matrix thead th:not(.featured) :global(.plan-button) {
		border-color: var(--foreground);
		color: var(--foreground);
	}
	.pricing-matrix h3 {
		font-size: 1.5rem;
		font-weight: 650;
		letter-spacing: -0.025em;
	}
	.best-for {
		min-height: 3.4em;
		margin-top: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.875rem;
		font-weight: 400;
		line-height: 1.65;
		text-wrap: pretty;
	}
	.price-line {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.15rem;
		margin-top: 1rem;
		font-size: clamp(2rem, 3.3vw, 3.25rem);
		font-weight: 650;
		letter-spacing: -0.035em;
		line-height: 1.1;
	}
	.price-line > span {
		color: var(--muted-foreground);
		font-size: 0.75rem;
		font-weight: 400;
		letter-spacing: normal;
	}
	:global(.plan-button) {
		min-height: 2.75rem;
		margin-top: 1rem;
	}
	.pricing-matrix tbody th {
		font-weight: 450;
	}
	.pricing-matrix tbody td {
		font-size: 1.125rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.pricing-matrix .group-heading th {
		padding-top: 1.5rem;
		padding-bottom: 0.75rem;
		font-size: 1rem;
		font-weight: 650;
	}
	.reassurance {
		display: grid;
		gap: 1.25rem 3rem;
		margin-top: 1.5rem;
		padding: 1.25rem 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1rem;
		font-size: 0.9375rem;
		line-height: 1.6;
	}
	.assurances {
		display: grid;
		gap: 0.75rem;
		align-content: center;
	}
	.assurances li,
	.same-plan li {
		display: flex;
		gap: 0.625rem;
		align-items: flex-start;
	}
	.reassurance :global(svg),
	.same-plan :global(svg) {
		flex: none;
		width: 1.125rem;
		height: 1.125rem;
		margin-top: 0.2rem;
	}
	.reassurance a,
	.purchase-details a {
		color: var(--foreground);
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
	.proof blockquote p {
		font-size: 1.0625rem;
		font-weight: 500;
		line-height: 1.5;
		text-wrap: pretty;
	}
	.proof figcaption {
		margin-top: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
	}
	.same-plan {
		margin-top: 1.5rem;
		border-block: 1px solid var(--border);
	}
	.same-plan > summary {
		min-height: 2.75rem;
		padding-block: 1rem;
		cursor: pointer;
		font-size: 1rem;
		font-weight: 650;
	}
	.same-plan-body {
		display: grid;
		gap: 1.5rem 3rem;
		padding-bottom: 1.5rem;
	}
	.same-plan h3 {
		margin-bottom: 0.75rem;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		font-weight: 550;
	}
	.same-plan dl > div {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		padding-block: 0.625rem;
		border-bottom: 1px solid var(--border);
	}
	.same-plan dd {
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.same-plan ul {
		display: grid;
		gap: 0.625rem;
	}
	.purchase-details {
		border-bottom: 1px solid var(--border);
		font-size: 0.875rem;
	}
	.purchase-details summary {
		padding-block: 1rem;
		min-height: 2.75rem;
		cursor: pointer;
		font-weight: 550;
	}
	.purchase-details > div {
		display: grid;
		gap: 0.75rem;
		padding-bottom: 1.5rem;
		color: var(--muted-foreground);
		line-height: 1.7;
	}
	@media (min-width: 48rem) {
		.reassurance {
			grid-template-columns: 1fr 1fr;
		}
		.proof {
			padding-left: 1.5rem;
			border-left: 1px solid var(--border);
		}
		.same-plan-body {
			grid-template-columns: 1fr 1.4fr;
		}
		.same-plan ul {
			grid-template-columns: 1fr 1fr;
			column-gap: 1.5rem;
		}
	}
	@media (max-width: 63.99rem) {
		.pricing-matrix th,
		.pricing-matrix td {
			padding-inline: 0.875rem;
		}
	}
	@media (max-width: 47.99rem) {
		.pricing-toolbar {
			align-items: stretch;
			flex-direction: column;
			gap: 1rem;
			padding-bottom: 0.75rem;
		}
		.billing-toggle :global(button) {
			flex: 1;
		}
		.mobile-plan-picker {
			display: flex;
			margin-bottom: 1rem;
		}
		.mobile-plan-picker :global(button) {
			flex: 1;
			min-height: 2.75rem;
		}
		.pricing-matrix {
			display: grid;
			grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
		}
		.pricing-matrix thead,
		.pricing-matrix tbody,
		.pricing-matrix tr {
			display: contents;
		}
		.pricing-matrix [data-active='false'] {
			display: none;
		}
		.pricing-matrix thead th {
			position: static;
			width: auto;
			padding: 1.25rem 0.75rem;
		}
		.pricing-matrix thead .matrix-intro {
			display: none;
		}
		.pricing-matrix thead th[data-active='true'] {
			grid-column: 1 / -1;
			border-radius: 1rem;
		}
		.pricing-matrix tbody .featured,
		.pricing-matrix tbody tr:last-child .featured {
			border-radius: 0;
			border-bottom-color: var(--border);
			background: none;
			color: inherit;
		}
		.pricing-matrix th,
		.pricing-matrix td {
			min-width: 0;
			padding: 0.875rem 0.75rem;
			font-size: 0.875rem;
			overflow-wrap: anywhere;
		}
		.pricing-matrix tbody th {
			padding-left: 0;
		}
		.pricing-matrix tbody td {
			font-size: 1rem;
			text-align: right;
		}
		.pricing-matrix .group-heading th {
			grid-column: 1 / -1;
		}
		.pricing-matrix h3 {
			font-size: 1.35rem;
		}
		.best-for {
			font-size: 0.8125rem;
			min-height: 0;
		}
		.price-line {
			font-size: 2rem;
		}
		.reassurance {
			padding: 1rem;
		}
		.proof {
			padding-top: 1rem;
			border-top: 1px solid var(--border);
		}
	}
</style>
