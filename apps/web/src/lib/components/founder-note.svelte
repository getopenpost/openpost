<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import FeedbackIcon from './feedback-icon.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { isHostedEdition } from '#lib/edition.ts';

	let { compact = false }: { compact?: boolean } = $props();
</script>

{#if isHostedEdition()}
	<div class={compact ? '' : 'space-y-2 border-t pt-4 text-start text-sm'}>
		{#if !compact}
			<p class="font-medium">{m.founder_hello()}</p>
			<p class="leading-5 text-pretty text-muted-foreground">
				{m.founder_welcome()}
				{m.founder_reply()}
			</p>
			<p class="leading-5 text-pretty text-muted-foreground">{m.founder_priority()}</p>
		{/if}
		<Button type="button" size="sm" variant="outline" onclick={() => ui.openFeedback()}>
			<FeedbackIcon class="size-4" />
			{m.founder_message()}
		</Button>
	</div>
{/if}
