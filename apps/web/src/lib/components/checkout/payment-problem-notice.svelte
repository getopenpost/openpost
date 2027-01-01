<script lang="ts">
	import type { PaymentProblem } from '#lib/checkout-recovery.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import ContactFounder from './contact-founder.svelte';

	interface Props {
		problem: PaymentProblem;
		/** What the bank was asked for to start a free trial. Absent when money was due. */
		trialAmount?: string;
	}

	let { problem, trialAmount }: Props = $props();

	const headline = $derived.by(() => {
		if (problem === 'failed') return m.billing_checkout_payment_failed();
		return trialAmount
			? m.billing_checkout_trial_declined({ amount: trialAmount })
			: m.billing_checkout_payment_declined();
	});

	/** The payment form can be taller than the screen, so the notice may open out of sight. */
	function showOnScreen(notice: HTMLElement) {
		notice.scrollIntoView({ block: 'nearest' });
	}
</script>

<div class="scroll-mb-4" {@attach showOnScreen}>
	<InlineNotice tone="warning">
		<p class="font-medium">{headline}</p>
		<p class="mt-1">
			{#if problem === 'declined'}{m.billing_checkout_bank_reason()}{/if}
			{m.billing_checkout_other_methods()}
		</p>
		{#snippet actions()}
			<ContactFounder />
		{/snippet}
	</InlineNotice>
</div>
