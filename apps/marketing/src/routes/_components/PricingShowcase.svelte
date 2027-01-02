<script lang="ts">
	import { resolve } from '$app/paths';
	import Check from '@lucide/svelte/icons/check';
	import { planCatalog } from '@openpost/plan-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { billingSettingsUrl, managedPaymentExpectation, managedTrialNote } from '../_marketing';
	import PlanCards from './PlanCards.svelte';

	type Plan = (typeof planCatalog.plans)[number];
	let billingPeriod = $state<'monthly' | 'annual'>('monthly');
	const pressed = <T extends string>(active: boolean, variant: T) => (active ? variant : 'ghost');
	const plans = planCatalog.plans;
	const dollars = (value: number) =>
		`$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
	const billingAnnouncement = $derived(
		`${billingPeriod === 'annual' ? 'Yearly' : 'Monthly'} billing selected. ${plans
			.map(
				(plan) =>
					`${plan.name}: ${
						billingPeriod === 'annual'
							? `${dollars(plan.annual_price_usd)} per year`
							: `${dollars(plan.monthly_price_usd)} per month`
					}`
			)
			.join('. ')}.`
	);
	const count = (value: number) => value.toLocaleString('en-US');
	const gigabytes = (bytes: number) => `${bytes / 1_000_000_000} GB`;
	const limitRows = [
		{ label: 'Workspaces', value: (p: Plan) => count(p.limits.workspaces) },
		{
			label: 'AI per organization / month',
			value: (p: Plan) => dollars(p.limits.ai_usage_monthly_usd)
		},
		{ label: 'Social accounts', value: (p: Plan) => count(p.limits.social_accounts) },
		{ label: 'People, including you', value: (p: Plan) => count(p.limits.team_members) },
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
	const included = [
		'One post, tailored for each network',
		'Calendar and scheduling',
		'Image editor, video editor and recorder',
		'AI writing and image alt text',
		'Media library and templates',
		'Analytics for supported accounts',
		'Comments, replies and supported inboxes',
		'API, CLI and MCP'
	];
</script>

<div class="pricing-showcase">
	<div class="pricing-toolbar">
		<p>
			{managedTrialNote} The trial includes {dollars(planCatalog.purchase_terms.trial_ai_usage_usd)} of
			AI.
		</p>
		<div class="billing-toggle" role="group" aria-label="Billing period">
			<Button
				variant={pressed(billingPeriod === 'monthly', 'default')}
				aria-pressed={billingPeriod === 'monthly'}
				onclick={() => (billingPeriod = 'monthly')}
			>
				Monthly
			</Button>
			<Button
				variant={pressed(billingPeriod === 'annual', 'default')}
				aria-pressed={billingPeriod === 'annual'}
				onclick={() => (billingPeriod = 'annual')}
			>
				Yearly <span>2 months free</span>
			</Button>
		</div>
	</div>
	<p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{billingAnnouncement}</p>

	<PlanCards {billingPeriod} showBestFor />

	<div class="pricing-details">
		<section aria-labelledby="included-title">
			<h3 id="included-title">Every plan includes</h3>
			<ul class="included-list">
				{#each included as item (item)}
					<li><Check aria-hidden="true" />{item}</li>
				{/each}
			</ul>
		</section>
		<section aria-labelledby="fair-use-title">
			<h3 id="fair-use-title">Fair-use limits, no overage bills</h3>
			<p>
				AI usage depends on the task. At about $0.001 per draft or $0.05 per picture, $10 covers
				roughly 10,000 drafts or 200 pictures. You can keep writing and publishing when AI runs out.
				For help choosing a plan, <a class="focus-ring" href={resolve('/contact')}>message us</a>.
			</p>
			<div class="faq-list purchase-details">
				<details>
					<summary class="focus-ring">Limits by plan</summary>
					<div class="limits-scroll">
						<table class="limits-table">
							<caption class="sr-only"> Limits by plan </caption>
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
					<p>
						Your workspaces share one AI allowance. Other limits apply per workspace. Monthly limits
						reset on the first day of each month (UTC). One post counts once across all threads and
						networks. Hitting a cap pauses that action with no overage bill.
					</p>
				</details>
				<details>
					<summary class="focus-ring">Trial and billing details</summary>
					<p>
						{managedPaymentExpectation} You’ll see the renewal date and price before you start. Cancel
						anytime in
						<a class="focus-ring" href={billingSettingsUrl}>Billing settings</a> before renewal.
					</p>
					<p>
						Prices are in USD before tax. Paddle is the Merchant of Record and calculates tax at
						checkout.
						<a class="focus-ring" href={resolve('/refunds')}>Refund policy</a>
						·
						<a class="focus-ring" href={resolve('/terms')}>Billing terms</a>
					</p>
				</details>
			</div>
		</section>
	</div>
</div>

<style>
	.pricing-showcase {
		min-width: 0;
		container-type: inline-size;
	}
	.pricing-toolbar {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 1.5rem;
		padding-bottom: 1.5rem;
	}
	.pricing-toolbar p {
		color: var(--muted-foreground);
		font-size: 0.875rem;
		line-height: 1.7;
	}
	.billing-toggle {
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
	@container (max-width: 16rem) {
		.billing-toggle {
			flex-direction: column;
			max-width: 100%;
		}
		.billing-toggle :global(button) {
			flex-wrap: wrap;
			white-space: normal;
			height: auto;
			padding-inline: 0.25rem;
			row-gap: 0;
		}
	}
	.pricing-details {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 2.5rem;
		margin-top: clamp(2.5rem, 5vw, 4rem);
	}
	.pricing-details h3 {
		font-size: 1.25rem;
		font-weight: 650;
		letter-spacing: -0.02em;
	}
	.pricing-details section > p {
		max-width: 60ch;
		margin-top: 0.75rem;
		color: var(--muted-foreground);
		line-height: 1.7;
	}
	.pricing-details a {
		color: var(--foreground);
		font-weight: 550;
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
	.included-list {
		display: grid;
		gap: 0.625rem 1.5rem;
		margin-top: 1rem;
	}
	.included-list li {
		display: flex;
		gap: 0.625rem;
		align-items: flex-start;
		line-height: 1.5;
	}
	.included-list :global(svg) {
		flex: none;
		width: 1.125rem;
		height: 1.125rem;
		margin-top: 0.15rem;
	}
	.purchase-details {
		margin-top: 1.25rem;
	}
	.limits-scroll {
		position: relative;
		overflow-x: auto;
	}
	.limits-table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.875rem;
		font-variant-numeric: tabular-nums;
		text-align: start;
	}
	.limits-table th,
	.limits-table td {
		padding: 0.625rem 0.75rem;
		border-bottom: 1px solid var(--border);
		text-align: start;
	}
	.limits-table th[scope='row'] {
		padding-inline-start: 0;
		font-weight: 450;
	}
	.limits-table thead th {
		font-weight: 650;
	}
	@media (min-width: 40rem) {
		.included-list {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@media (min-width: 64rem) {
		.pricing-details {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 4rem;
		}
	}
	@media (max-width: 47.99rem) {
		.pricing-toolbar {
			align-items: stretch;
			flex-direction: column;
			gap: 1rem;
			padding-bottom: 1rem;
		}
		.billing-toggle :global(button) {
			flex: 1;
		}
	}
</style>
