<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	let {
		triage,
		onclear,
		busy
	}: {
		triage: components['schemas']['CommentTriage'];
		onclear?: (() => void) | undefined;
		busy: boolean;
	} = $props();
	const intents = $derived({
		lead: m.engagement_triage_lead(),
		question: m.common_question(),
		support: m.preview_support(),
		feedback: m.review_feedback(),
		praise: m.engagement_triage_praise(),
		other: ''
	});
	const intent = $derived(triage.intent && intents[triage.intent]);
</script>

{#if triage.suspected_spam || intent || triage.needs_reply}
	<div
		class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs wrap-anywhere text-muted-foreground"
	>
		{#if triage.suspected_spam}
			<span class="rounded-sm bg-muted px-1.5 py-0.5 font-medium text-foreground"
				>{m.engagement_triage_spam()}</span
			>
			{#if onclear}
				<Button
					variant="ghost"
					size="sm"
					multiline
					class="min-h-8 max-w-full px-2 text-xs underline underline-offset-4"
					disabled={busy}
					onclick={onclear}>{m.engagement_triage_not_spam()}</Button
				>
			{/if}
		{:else}
			{#if intent}<span class="rounded-sm bg-muted px-1.5 py-0.5 font-medium">{intent}</span>{/if}
			{#if triage.needs_reply}<span>{m.engagement_triage_reply()}</span>{/if}
		{/if}
	</div>
{/if}
