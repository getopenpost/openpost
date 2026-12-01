<script lang="ts">
	import { page } from '$app/state';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PurchaseChoiceErrorCode } from '#lib/purchase-choice.ts';
	import { purchaseChoiceChangeHref } from '#lib/purchase-choice.ts';

	let resolveHref = $derived(purchaseChoiceChangeHref(page.url));

	let {
		code,
		className = ''
	}: {
		code: PurchaseChoiceErrorCode;
		className?: string;
	} = $props();

	const message = $derived.by(() => {
		switch (code) {
			case 'missing':
				return m.purchase_choice_missing();
			case 'invalid':
				return m.purchase_choice_invalid();
			case 'expired':
				return m.purchase_choice_expired();
			case 'mismatch':
				return m.purchase_choice_mismatch();
			default:
				return m.purchase_choice_unavailable();
		}
	});
</script>

<div class={className}>
	<InlineNotice tone="error" {message} />
	<Button href={resolveHref} variant="outline" class="mt-3 w-full">
		{m.purchase_choice_choose_again()}
	</Button>
</div>
