<script module lang="ts">
	/** What every plan includes, grouped. The home page shows the first items as one row. */
	export const everyPlanGroups = [
		{
			title: 'Create',
			items: [
				'Composer & channel-specific versions',
				'Image Editor, Video Editor & Recorder',
				'AI writing & image alt text',
				'Media library & reusable templates'
			]
		},
		{
			title: 'Publish and follow up',
			items: [
				'Calendar & scheduling',
				'Comments, replies & supported inboxes',
				'Analytics for supported accounts'
			]
		},
		{
			title: 'Connect',
			items: ['HTTP API, CLI & MCP', 'No additional usage charges']
		}
	] as const;
	export const everyPlanFeatures: readonly string[] = everyPlanGroups.flatMap((group) => [
		...group.items
	]);
</script>

<script lang="ts">
	import { resolve } from '$app/paths';
	import { planCatalog } from '@openpost/plan-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { appUrl } from '../_marketing';
	import AnimatedPrice from './AnimatedPrice.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';

	interface Props {
		billingPeriod?: 'monthly' | 'annual';
		/** `compact` for the home page; `full` adds the billing note and puts the button under the price. */
		variant?: 'compact' | 'full';
		/** Adds the agencies link to the Agency card. */
		agencyLink?: boolean;
	}
	let { billingPeriod = 'monthly', variant = 'full', agencyLink = false }: Props = $props();

	type Plan = (typeof planCatalog.plans)[number];
	const count = (value: number, singular: string, plural = `${singular}s`) =>
		`${value.toLocaleString('en-US')} ${value === 1 ? singular : plural}`;
	const workspaces = (plan: Plan) => count(plan.limits.workspaces, 'workspace');
	const people = (plan: Plan) =>
		plan.limits.team_members === 1
			? 'Just you'
			: `${count(plan.limits.team_members, 'person', 'people')} each`;
	const price = (plan: Plan) =>
		billingPeriod === 'annual' ? plan.annual_price_usd : plan.monthly_price_usd;
</script>

<ul class="plan-cards" data-variant={variant}>
	{#each planCatalog.plans as plan, index (plan.id)}
		<li
			class="plan-card"
			class:featured={plan.featured}
			data-plan-id={plan.id}
			use:reveal={{ delay: index * STAGGER_MS }}
		>
			<article aria-labelledby={`plan-${variant}-${plan.id}`}>
				<div class="plan-top">
					<h3 id={`plan-${variant}-${plan.id}`}>{plan.name}</h3>
					{#if plan.featured}<span class="plan-pill">Recommended</span>{/if}
				</div>
				{#if variant === 'compact'}
					<p class="best-for">Best for {plan.best_for}.</p>
				{/if}
				<p class="price-line">
					<AnimatedPrice value={price(plan)} /><span
						>/{billingPeriod === 'annual' ? 'year' : 'month'}</span
					>
				</p>
				{#if variant === 'full'}
					<p class="billing-note">
						{billingPeriod === 'annual' ? 'Billed yearly. 2 months free.' : 'Billed monthly.'}
					</p>
					<Button
						href={`${appUrl}/register?plan=${plan.id}&billing_period=${billingPeriod}`}
						variant={plan.featured ? 'default' : 'outline'}
						size="lg"
						class="marketing-cta plan-button">Start {plan.name}</Button
					>
					<p class="best-for">Best for {plan.best_for}.</p>
				{/if}
				<p class="plan-chip">
					<span>{workspaces(plan)}</span><span aria-hidden="true">·</span><span>{people(plan)}</span
					>
				</p>
				{#if agencyLink && plan.id === 'agency'}
					<a class="focus-ring marketing-link agency-link" href={resolve('/agencies')}
						>See OpenPost for agencies</a
					>
				{/if}
				{#if variant === 'compact'}
					<Button
						href={`${appUrl}/register?plan=${plan.id}&billing_period=${billingPeriod}`}
						variant={plan.featured ? 'default' : 'outline'}
						size="lg"
						class="marketing-cta plan-button plan-button--end">Start {plan.name}</Button
					>
				{/if}
			</article>
		</li>
	{/each}
</ul>

<style>
	.plan-cards {
		display: grid;
		gap: 1rem;
	}
	.plan-card article {
		display: flex;
		height: 100%;
		flex-direction: column;
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1.25rem;
		background: var(--card);
	}
	.plan-card.featured article {
		border-color: color-mix(in oklch, var(--marketing-mint-ink) 22%, transparent);
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.plan-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		min-height: 1.875rem;
	}
	h3 {
		font-size: 1.375rem;
		font-weight: 650;
		letter-spacing: -0.025em;
	}
	.plan-pill {
		padding: 0.25rem 0.625rem;
		border-radius: 999px;
		background: var(--marketing-mint-ink);
		color: var(--marketing-mint);
		font-size: 0.8125rem;
		font-weight: 600;
		line-height: 1.3;
	}
	.best-for {
		margin-top: 0.375rem;
		color: var(--muted-foreground);
		font-size: 1rem;
		line-height: 1.5;
		text-wrap: pretty;
	}
	.featured .best-for,
	.featured .price-line > span,
	.featured .billing-note {
		color: color-mix(in oklch, var(--marketing-mint-ink) 82%, transparent);
	}
	.price-line {
		display: flex;
		align-items: baseline;
		gap: 0.2rem;
		margin-top: 1.25rem;
		font-size: clamp(2.5rem, 4vw, 3.25rem);
		font-weight: 650;
		letter-spacing: -0.035em;
		line-height: 1;
	}
	.price-line > span {
		color: var(--muted-foreground);
		font-size: 1rem;
		font-weight: 450;
		letter-spacing: normal;
	}
	.billing-note {
		margin-top: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.875rem;
	}
	.plan-card :global(.plan-button) {
		width: 100%;
		margin-top: 1.25rem;
	}
	/* Outline buttons keep a visible edge and readable text on the dark canvas. */
	:global(.dark) .plan-card:not(.featured) :global(.plan-button) {
		border-color: var(--foreground);
		color: var(--foreground);
	}
	[data-variant='full'] .best-for {
		margin-top: 1.25rem;
	}
	/* The one thing that differs between plans. */
	.plan-chip {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 0.5rem;
		align-self: flex-start;
		margin-top: 1rem;
		padding: 0.5rem 0.75rem;
		border-radius: 0.625rem;
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
		font-size: 0.9375rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.featured .plan-chip {
		background: color-mix(in oklch, var(--marketing-mint-ink) 10%, transparent);
		color: var(--marketing-mint-ink);
	}
	/* Compact cards end on the button, aligned across cards of different lengths. */
	.plan-card :global(.plan-button--end) {
		margin-top: auto;
	}
	[data-variant='compact'] .plan-chip {
		margin-bottom: 1.25rem;
	}
	.agency-link {
		align-self: flex-start;
		margin-top: -0.75rem;
		margin-bottom: 0.75rem;
		font-size: 0.875rem;
	}
	@media (min-width: 56rem) {
		.plan-cards {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 1.5rem;
		}
	}
</style>
