<script lang="ts">
	import type { PurchaseChoice } from '#lib/purchase-choice.ts';
	import { formatMoney } from '#lib/format-number.ts';
	import { m } from '#lib/paraglide/messages.js';

	let { choice }: { choice: PurchaseChoice } = $props();
</script>

<section
	class="rounded-lg border bg-muted/20 px-4 py-3"
	aria-label={m.purchase_choice_heading()}
	data-testid="purchase-choice"
	data-replay-words
>
	<p class="flex flex-wrap items-baseline justify-between gap-x-4 text-sm font-medium">
		<span>OpenPost {choice.plan_name}</span>
		<span class="tabular-nums"
			>{formatMoney(choice.list_price_usd)}{choice.billing_period === 'annual'
				? m.purchase_choice_per_year()
				: m.settings_price_per_month()}</span
		>
	</p>
	<p class="mt-1 text-sm text-pretty text-muted-foreground">
		{choice.card_required
			? m.purchase_choice_trial_card({ days: choice.trial_days })
			: m.purchase_choice_trial({ days: choice.trial_days })}
	</p>
</section>
