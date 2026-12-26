<script lang="ts">
	import { Label } from '@openpost/ui/components/label';
	import { Textarea } from '@openpost/ui/components/textarea';
	import InlineNotice from '@openpost/web/lib/components/inline-notice.svelte';

	let text = $state('');
</script>

<div class="grid w-full max-w-xs gap-2">
	<Label for="notice-alt">Describe the picture</Label>
	<Textarea id="notice-alt" rows={2} placeholder="A green cup on a shelf" bind:value={text} />
	{#if !text.trim()}
		<InlineNotice size="compact" tone="warning" message="Screen readers will skip this picture." />
	{/if}
</div>
