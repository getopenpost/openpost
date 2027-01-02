<script lang="ts">
	import { planCatalog } from '@openpost/plan-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { DitherFade } from '@openpost/ui/components/dither';
	import { appUrl } from '../_marketing';
	import AnimatedPrice from './AnimatedPrice.svelte';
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
	/** Paints from the coast at the top of the page. */
	const paints = ['--plan-dawn', '--plan-hill', '--plan-sea'] as const;
</script>

<ul class="plan-cards">
	{#each planCatalog.plans as plan, index (plan.id)}
		<li
			class="plan-card"
			class:featured={plan.featured}
			data-plan-id={plan.id}
			use:reveal={{ delay: index * STAGGER_MS }}
		>
			<article aria-labelledby={`plan-${plan.id}`}>
				<!-- Every plan has the same tools, so the picture is the difference: workspaces, with people in them. -->
				<div class="picture" aria-hidden="true">
					<DitherFade side="top" size="100%" color={paints[index % paints.length]} />
					<div
						class="spaces"
						style:--across={Math.min(5, plan.limits.workspaces)}
						style:--size={plan.limits.workspaces === 1 ? 2 : plan.limits.workspaces < 5 ? 1.5 : 1}
					>
						{#each { length: plan.limits.workspaces } as _, space (space)}
							<span class="space" class:alone={plan.limits.team_members === 1}>
								{#each { length: plan.limits.team_members } as _, person (person)}<i></i>{/each}
							</span>
						{/each}
					</div>
				</div>
				<div class="plan-top">
					<h3 id={`plan-${plan.id}`}>{plan.name}</h3>
					{#if plan.featured}<span class="plan-pill">Recommended</span>{/if}
				</div>
				{#if showBestFor}<p class="best-for">Best for {plan.best_for}.</p>{/if}
				<p class="price-line">
					<AnimatedPrice
						value={billingPeriod === 'annual' ? plan.annual_price_usd : plan.monthly_price_usd}
					/><span
						>/{periodUnit}{#if billingPeriod === 'annual'}, about ${Math.round(
								plan.annual_price_usd / 12
							)} a month{/if}</span
					>
				</p>
				<p class="who">
					{workspaces(plan)}, {people(plan).toLowerCase()}
					<span
						>{plan.limits.social_accounts} social accounts{plan.limits.workspaces > 1
							? ' in each'
							: ''}</span
					>
					<span>AI included, up to ${plan.limits.ai_usage_monthly_usd} a month</span>
				</p>
				<Button
					href={`${appUrl}/register?plan=${plan.id}&billing_period=${billingPeriod}`}
					variant={plan.featured ? 'focal' : 'outline'}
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
		--plan-dawn: oklch(0.79 0.12 48);
		--plan-hill: oklch(0.74 0.06 118);
		--plan-sea: oklch(0.72 0.05 235);
		container-type: inline-size;
	}
	:global(.dark) .plan-card {
		--plan-dawn: oklch(0.58 0.13 45);
		--plan-hill: oklch(0.45 0.045 125);
		--plan-sea: oklch(0.45 0.05 240);
	}
	.plan-card article {
		display: flex;
		height: 100%;
		flex-direction: column;
		padding: 0.5rem 0.5rem 1.5rem;
		border-radius: 1.25rem;
		background: var(--card);
		box-shadow:
			0 0 0 1px var(--border),
			0 1.25rem 2.5rem -2rem color-mix(in oklab, var(--art-shade) 45%, transparent);
	}
	.plan-card article > :not(.picture) {
		margin-inline: 1rem;
	}
	.picture {
		position: relative;
		display: grid;
		place-items: center;
		height: 8.5rem;
		margin-bottom: 1rem;
		overflow: clip;
		border-radius: 0.875rem;
	}
	.spaces {
		position: relative;
		display: grid;
		grid-template-columns: repeat(var(--across), auto);
		gap: calc(0.5rem * var(--size));
	}
	/* One small window for each workspace, one dot for each person in it. */
	.space {
		display: grid;
		grid-template-columns: repeat(5, calc(0.3125rem * var(--size)));
		align-content: center;
		justify-content: center;
		gap: calc(0.1875rem * var(--size));
		width: calc(3rem * var(--size));
		height: calc(2.5rem * var(--size));
		border-radius: calc(0.4375rem + 0.0625rem * var(--size));
		background: var(--card);
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--art-shade) 14%, transparent),
			0 0.375rem 0.75rem -0.25rem color-mix(in oklab, var(--art-shade) 40%, transparent);
		transition: translate 320ms var(--marketing-ease-out);
	}
	.space.alone {
		grid-template-columns: auto;
	}
	.space i {
		aspect-ratio: 1;
		border-radius: 999px;
		background: var(--foreground);
	}
	.space.alone i {
		width: 1.125rem;
		background: var(--primary);
	}
	@media (hover: hover) and (prefers-reduced-motion: no-preference) {
		.plan-card:hover .space {
			translate: 0 -0.25rem;
		}
		.plan-card:hover .space:nth-child(even) {
			translate: 0 0.25rem;
		}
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
		background: color-mix(in oklab, var(--primary) 12%, var(--card));
		color: var(--primary);
		font-size: 0.8125rem;
		font-weight: 600;
		line-height: 1.3;
	}
	.best-for {
		margin-top: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.9375rem;
	}
	.price-line {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.2rem;
		margin-top: 0.625rem;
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
	/* Cards end on the button. */
	.plan-card article > :global(.plan-button) {
		width: auto;
		margin: auto 1rem 0;
	}
	/* Outline buttons keep a visible edge and readable text on the dark canvas. */
	:global(.dark) .plan-card:not(.featured) :global(.plan-button) {
		border-color: var(--foreground);
		color: var(--foreground);
	}
	.who {
		margin-block: 0.5rem 1.125rem;
		color: var(--muted-foreground);
		font-size: 1.0625rem;
		font-variant-numeric: tabular-nums;
	}
	.who span {
		display: block;
	}
	@container (max-width: 16rem) {
		.plan-card article {
			overflow-wrap: anywhere;
		}
		.spaces {
			scale: 0.8;
		}
		.plan-pill {
			padding-inline: 4cqi;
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
		.picture {
			height: clamp(8.5rem, 19vh, 11rem);
		}
		.plan-cards {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 1.5rem;
		}
	}
</style>
