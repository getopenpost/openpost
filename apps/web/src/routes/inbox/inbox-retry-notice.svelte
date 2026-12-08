<script lang="ts">
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { m } from '#lib/paraglide/messages.js';

	let { message, onretry }: { message: string; onretry: () => void } = $props();
</script>

<InlineNotice tone="error" {message}>
	{#snippet actions()}
		<Button variant="outline" size="sm" onclick={onretry}>{m.common_retry()}</Button>
	{/snippet}
</InlineNotice>
