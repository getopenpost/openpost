<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { Button } from '@openpost/ui/components/button';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import {
		billingPeriods,
		normalizeHostedPlanID,
		planCatalog,
		type BillingPeriod,
		type HostedPlanID
	} from '#lib/billing.ts';
	import { formatCount, formatMoney } from '#lib/format-number.ts';
	import { m } from '#lib/paraglide/messages.js';

	interface Props {
		planID: HostedPlanID;
		period: BillingPeriod;
		disabled?: boolean;
		onchoose: (planID: HostedPlanID, period: BillingPeriod) => void;
	}

	let { planID, period, disabled = false, onchoose }: Props = $props();

	function planFacts(limits: (typeof planCatalog.plans)[number]['limits']) {
		const accounts = formatCount(limits.social_accounts);
		return limits.workspaces === 1
			? `${m.settings_plan_limit_workspace_one()} · ${m.settings_plan_limit_social_accounts({ value: accounts })}`
			: `${m.settings_plan_limit_workspaces({ value: formatCount(limits.workspaces) })} · ${m.checkout_plan_accounts_each({ value: accounts })}`;
	}
</script>

<fieldset class="@container min-w-0 space-y-3" {disabled} data-replay-words>
	<legend class="sr-only">{m.purchase_choice_heading()}</legend>
	<div
		class="segments grid grid-cols-2 rounded-lg bg-muted p-1"
		{@attach segments}
		role="group"
		aria-label={m.checkout_billing_period()}
	>
		{#each billingPeriods as option (option)}
			<Button
				variant="ghost"
				size="sm"
				multiline
				class={[
					'flex-wrap gap-y-0',
					period === option ? 'hover:bg-transparent' : 'text-muted-foreground'
				]}
				aria-pressed={period === option}
				{disabled}
				onclick={() => onchoose(planID, option)}
			>
				{option === 'annual' ? m.settings_plan_yearly() : m.checkout_monthly()}
				{#if option === 'annual'}
					<span class="text-xs font-normal text-muted-foreground">
						{m.checkout_yearly_saving()}
					</span>
				{/if}
			</Button>
		{/each}
	</div>
	<RadioGroup.Root
		value={planID}
		name="plan"
		class="grid gap-2"
		aria-label={m.purchase_choice_heading()}
		{disabled}
		onValueChange={(value) => {
			const next = normalizeHostedPlanID(value);
			if (next) onchoose(next, period);
		}}
	>
		{#each planCatalog.plans as plan (plan.id)}
			<label
				class={[
					'grid min-h-14 cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2.5 wrap-anywhere transition-colors @min-[21rem]:grid-cols-[auto_minmax(0,1fr)_auto]',
					planID === plan.id ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/50'
				]}
			>
				<RadioGroup.Item value={plan.id} aria-label={plan.name} />
				<span class="min-w-0 flex-1">
					<span class="block text-sm font-medium">{plan.name}</span>
					<span class="block text-ui-start text-xs/5 text-muted-foreground" dir="auto">
						{planFacts(plan.limits)}
						<span class="block"
							>{m.ai_allowance_included({
								amount: formatMoney(plan.limits.ai_usage_monthly_usd)
							})}</span
						>
					</span>
				</span>
				<span
					class="col-start-2 text-ui-start text-sm tabular-nums @min-[21rem]:col-start-3"
					dir="auto"
				>
					{formatMoney(period === 'annual' ? plan.annual_price_usd : plan.monthly_price_usd)}<span
						class="text-muted-foreground"
					>
						{period === 'annual' ? m.purchase_choice_per_year() : m.settings_price_per_month()}
					</span>
				</span>
			</label>
		{/each}
	</RadioGroup.Root>
</fieldset>
