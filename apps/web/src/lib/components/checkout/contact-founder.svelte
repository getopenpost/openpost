<script lang="ts">
	import FounderNote from '#lib/components/founder-note.svelte';
	import { founderChatAvailable } from '#lib/feedback-label.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';

	const address = 'rodrigo@openpo.st';
</script>

{#if founderChatAvailable()}
	<FounderNote compact />
{:else}
	<Button variant="outline" size="sm" multiline href="mailto:{address}">
		{m.billing_checkout_email({ address })}
	</Button>
{/if}
