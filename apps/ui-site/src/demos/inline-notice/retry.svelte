<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '@openpost/web/lib/components/inline-notice.svelte';

	let state = $state<'failed' | 'trying' | 'sent'>('failed');

	function retry() {
		state = 'trying';
		setTimeout(() => (state = 'sent'), 1200);
	}
</script>

{#if state === 'sent'}
	<InlineNotice
		tone="success"
		message="Published on Threads."
		onDismiss={() => (state = 'failed')}
	/>
{:else}
	<InlineNotice tone="error" message="Threads did not answer. Your post is safe.">
		{#snippet actions()}
			<Button variant="outline" size="sm" disabled={state === 'trying'} onclick={retry}
				>{state === 'trying' ? 'Trying…' : 'Try again'}</Button
			>
		{/snippet}
	</InlineNotice>
{/if}
