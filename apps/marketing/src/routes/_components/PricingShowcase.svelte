<script lang="ts">
	import { resolve } from '$app/paths';
	import Check from '@lucide/svelte/icons/check';
	import { planCatalog } from '@openpost/plan-catalog';
	import { Button } from '@openpost/ui/components/button';
	import PlanCards, { everyPlanGroups } from './PlanCards.svelte';
	import { reveal } from './motion/reveal';

	interface Props {
		billingPeriod?: 'monthly' | 'annual';
		/** Id for the visually hidden plans heading, so the page section can be labelled by it. */
		headingId?: string;
	}
	let { billingPeriod = $bindable('monthly'), headingId }: Props = $props();
	const plans = planCatalog.plans;
	const dollars = (value: number) =>
		`$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
	const renewalPrice = (plan: (typeof plans)[number]) =>
		billingPeriod === 'annual'
			? `${dollars(plan.annual_price_usd)} per year`
			: `${dollars(plan.monthly_price_usd)} per month`;
	const billingAnnouncement = $derived(
		`${billingPeriod === 'annual' ? 'Yearly' : 'Monthly'} billing selected. ${plans.map((plan) => `${plan.name}: ${renewalPrice(plan)}`).join('. ')}.`
	);
	const planName = (id: string) => plans.find((plan) => plan.id === id)?.name ?? id;
</script>

<div class="pricing-showcase">
	<h2 id={headingId} class="sr-only">Plans</h2>
	<div class="billing-toggle" role="group" aria-label="Billing period">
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
	<p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{billingAnnouncement}</p>

	<PlanCards {billingPeriod} variant="full" />

	<section class="every-plan" aria-labelledby="every-plan-title" use:reveal>
		<h3 id="every-plan-title">Everything in every plan</h3>
		<div class="every-plan-groups">
			{#each everyPlanGroups as group (group.title)}
				<div>
					<h4>{group.title}</h4>
					<ul>
						{#each group.items as item (item)}
							<li><Check aria-hidden="true" />{item}</li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>
	</section>

	<p class="plan-helper">
		<strong>Which plan is mine?</strong>
		<span>One person, one brand: {planName('founder')}.</span>
		<span>A few people or a few brands: {planName('team')}.</span>
		<span
			>Client work: {planName('agency')}.
			<a class="focus-ring" href={resolve('/agencies')}>OpenPost for agencies</a></span
		>
	</p>
</div>

<style>
	.pricing-showcase {
		display: grid;
		min-width: 0;
	}
	.billing-toggle {
		display: flex;
		justify-self: center;
		gap: 0.25rem;
		margin-bottom: 1.75rem;
		padding: 0.25rem;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
		background: var(--card);
	}
	.billing-toggle :global(button) {
		min-height: 2.75rem;
		padding-inline: 1rem;
		font-size: 0.9375rem;
	}
	.billing-toggle span {
		margin-left: 0.25rem;
		font-size: 0.75rem;
		opacity: 0.8;
	}
	.every-plan {
		margin-top: 1.5rem;
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1.25rem;
	}
	.every-plan h3 {
		font-size: 1.125rem;
		font-weight: 650;
		letter-spacing: -0.015em;
	}
	.every-plan-groups {
		display: grid;
		gap: 1.25rem 2rem;
		margin-top: 1rem;
	}
	.every-plan h4 {
		margin-bottom: 0.625rem;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		font-weight: 600;
	}
	.every-plan ul {
		display: grid;
		gap: 0.5rem;
	}
	.every-plan li {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
		font-size: 1rem;
		line-height: 1.45;
	}
	.every-plan :global(svg) {
		flex: none;
		width: 1rem;
		height: 1rem;
		margin-top: 0.25rem;
		color: var(--marketing-soft-ink);
	}
	.plan-helper {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 1.25rem;
		margin-top: 1.5rem;
		font-size: 1rem;
		line-height: 1.6;
	}
	.plan-helper span {
		color: var(--muted-foreground);
	}
	.plan-helper a {
		color: var(--foreground);
		font-weight: 550;
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
	@media (min-width: 48rem) {
		.every-plan-groups {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@media (max-width: 47.99rem) {
		.billing-toggle {
			justify-self: stretch;
		}
		.billing-toggle :global(button) {
			flex: 1;
		}
		.plan-helper {
			flex-direction: column;
		}
	}
</style>
