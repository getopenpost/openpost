<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	/** Where a client's approval stands. `after` parts it from what comes before it. */
	let { state = '', after = false }: { state?: string; after?: boolean } = $props();

	const labels = new Map([
		['pending', m.review_pending],
		['needs_review', m.review_needs_review],
		['changes_requested', m.review_changes_requested],
		['approved', m.review_approved]
	]);
	const label = $derived(labels.get(state));
</script>

{#if label}
	{#if after}<span aria-hidden="true">·</span>{/if}
	<span class={state === 'changes_requested' ? 'font-medium text-destructive' : ''}>{label()}</span>
{/if}
