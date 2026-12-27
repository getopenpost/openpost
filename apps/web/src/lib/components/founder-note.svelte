<script lang="ts">
	import { feedbackLabel, isSupportOwner, openFeedback } from '#lib/feedback-label.ts';
	import { Button } from '@openpost/ui/components/button';
	import FeedbackIcon from './feedback-icon.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { isHostedEdition } from '#lib/edition.ts';

	let { compact = false }: { compact?: boolean } = $props();
</script>

{#if isHostedEdition() && !isSupportOwner()}
	{@const label = ui.hasUnreadFounderMessage ? m.founder_unread() : feedbackLabel()}
	<div class={compact ? '' : 'space-y-2 border-t pt-4 text-start text-sm'}>
		{#if !compact && !ui.hasUnreadFounderMessage}
			<p class="font-medium">{m.founder_hello()}</p>
			<p class="leading-5 text-pretty text-muted-foreground">
				{m.founder_welcome()}
				{m.founder_reply()}
			</p>
			<p class="leading-5 text-pretty text-muted-foreground">{m.founder_priority()}</p>
		{/if}
		<Button
			type="button"
			size="sm"
			variant="outline"
			multiline
			class={ui.hasUnreadFounderMessage
				? 'gap-2 border-action-focal/30 bg-action-focal/10 text-foreground'
				: ''}
			aria-label={label}
			onclick={() => openFeedback()}
		>
			<FeedbackIcon class="size-4" />
			{label}
		</Button>
	</div>
{/if}
