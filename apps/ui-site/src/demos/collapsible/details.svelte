<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Collapsible from '@openpost/ui/components/collapsible';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';

	let open = $state(true);
</script>

<Collapsible.Root bind:open class="w-full max-w-xs">
	<Collapsible.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="ghost" class="w-full justify-between">
				Link tracking
				<ChevronDown class={['transition-transform', open && 'rotate-180']} />
			</Button>
		{/snippet}
	</Collapsible.Trigger>
	<Collapsible.Content>
		<dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 px-3 py-2 text-sm">
			<dt class="text-muted-foreground">Source</dt>
			<dd>instagram</dd>
			<dt class="text-muted-foreground">Medium</dt>
			<dd>social</dd>
			<dt class="text-muted-foreground">Campaign</dt>
			<dd>autumn-sale</dd>
		</dl>
	</Collapsible.Content>
</Collapsible.Root>
