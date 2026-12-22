<script lang="ts">
	import { planCatalog } from '@openpost/plan-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { DitherShader } from '@openpost/ui/components/dither';
	import { appUrl } from '../_marketing';
	import AnimatedPrice from './AnimatedPrice.svelte';
	import { SILK } from './landing/scenes';
	import { reveal, STAGGER_MS } from './motion/reveal';

	let {
		billingPeriod = 'monthly',
		showBestFor = false
	}: { billingPeriod?: 'monthly' | 'annual'; showBestFor?: boolean } = $props();
	const periodUnit = $derived(billingPeriod === 'annual' ? 'year' : 'month');

	type Plan = (typeof planCatalog.plans)[number];
	const count = (value: number, singular: string, plural = `${singular}s`) =>
		`${value.toLocaleString('en-US')} ${value === 1 ? singular : plural}`;
	const workspaces = (plan: Plan) => count(plan.limits.workspaces, 'workspace');
	const people = (plan: Plan) =>
		plan.limits.team_members === 1
			? 'Just you'
			: `${count(plan.limits.team_members, 'person', 'people')} each`;
</script>

<ul class="plan-cards">
	{#each planCatalog.plans as plan, index (plan.id)}
		<li
			class="plan-card"
			class:featured={plan.featured}
			data-plan-id={plan.id}
			use:reveal={{ delay: index * STAGGER_MS }}
		>
			<article
				class={{ dark: plan.featured, 'cream-cta': plan.featured }}
				aria-labelledby={`plan-${plan.id}`}
			>
				{#if plan.featured}
					<div class="silk">
						<DitherShader
							class="size-full"
							field={SILK}
							palette={['#0f2e21', '#17402f', '#1f5540', '#2c7556']}
							matrix="blue-noise"
							cell={1.5}
							fps={30}
							stillTime={6}
						/>
					</div>
				{/if}
				<div class="plan-top">
					<h3 id={`plan-${plan.id}`}>{plan.name}</h3>
					{#if plan.featured}<span class="plan-pill">Recommended</span>{/if}
				</div>
				{#if showBestFor}<p class="best-for">Best for {plan.best_for}.</p>{/if}
				<p class="price-line">
					<AnimatedPrice
						value={billingPeriod === 'annual' ? plan.annual_price_usd : plan.monthly_price_usd}
					/><span>/{periodUnit}</span>
				</p>
				<p class="plan-chip">
					<span>{workspaces(plan)}</span><span aria-hidden="true">·</span><span>
						{people(plan)}
					</span>
				</p>
				<Button
					href={`${appUrl}/register?plan=${plan.id}&billing_period=${billingPeriod}`}
					variant={plan.featured ? 'default' : 'outline'}
					size="lg"
					class="marketing-cta plan-button"
				>
					Start {plan.name}
				</Button>
			</article>
		</li>
	{/each}
</ul>

<style>
	.plan-cards {
		display: grid;
		gap: 1rem;
	}
	.plan-card {
		container-type: inline-size;
	}
	.plan-card article {
		display: flex;
		height: 100%;
		flex-direction: column;
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1rem;
		background: var(--card);
	}
	.plan-card.featured article {
		position: relative;
		isolation: isolate;
		overflow: clip;
		border-color: transparent;
		background: #17402f;
		color: #fffaf0;
	}
	.silk {
		position: absolute;
		z-index: -1;
		inset: 0;
	}
	.plan-top {
		display: flex;
		flex-wrap: wrap;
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
		background: var(--art-amber);
		color: #2b1a05;
		font-size: 0.8125rem;
		font-weight: 600;
		line-height: 1.3;
	}
	.best-for {
		margin-top: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.9375rem;
	}
	.featured .best-for {
		color: #fffaf0;
	}
	.price-line {
		display: flex;
		flex-wrap: wrap;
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
	.featured .price-line > span {
		color: #fffaf0;
	}
	/* Cards end on the button. */
	.plan-card :global(.plan-button) {
		width: 100%;
		margin-top: auto;
	}
	/* Outline buttons keep a visible edge and readable text on the dark canvas. */
	:global(.dark) .plan-card:not(.featured) :global(.plan-button) {
		border-color: var(--foreground);
		color: var(--foreground);
	}
	/* The one thing that differs between plans. */
	.plan-chip {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 0.5rem;
		align-self: flex-start;
		margin-block: 1rem 1.5rem;
		padding: 0.5rem 0.75rem;
		border-radius: 0.625rem;
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
		font-size: 0.9375rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.featured .plan-chip {
		background: #0f2e21;
		color: #fffaf0;
	}
	@container (max-width: 16rem) {
		.plan-card article {
			padding-inline: 5cqi;
			overflow-wrap: anywhere;
		}
		.plan-pill {
			padding-inline: 4cqi;
		}
		.plan-chip {
			flex-direction: column;
			padding-inline: 4cqi;
		}
		.plan-chip [aria-hidden] {
			display: none;
		}
		.plan-card :global(.plan-button) {
			min-block-size: 3rem;
			block-size: auto;
			padding-inline: 4cqi;
			white-space: normal;
			text-align: center;
		}
	}
	@media (min-width: 56rem) {
		.plan-cards {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 1.5rem;
		}
	}
</style>
