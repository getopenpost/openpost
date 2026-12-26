<script lang="ts">
	import { Badge } from '@openpost/ui/components/badge';
	import Disclosure from '@openpost/web/lib/components/disclosure.svelte';
</script>

<Disclosure boxed icon="repeat" summary="Repost the print sale" class="w-full max-w-sm">
	{#snippet summaryEnd()}<Badge>On</Badge>{/snippet}
	<p class="px-4 pb-4 text-sm text-muted-foreground">
		Goes out again after two weeks, on Bluesky and Threads.
	</p>
</Disclosure>
