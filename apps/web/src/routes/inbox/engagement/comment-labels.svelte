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
	<div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
		{#if triage.suspected_spam}
			<span class="rounded-sm bg-muted px-1.5 py-0.5 font-medium text-foreground"
				>{m.engagement_triage_spam()}</span
			>
			{#if onclear}
				<Button
					variant="ghost"
					size="sm"
					class="h-8 px-2 text-xs underline underline-offset-4 pointer-coarse:min-h-11"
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
