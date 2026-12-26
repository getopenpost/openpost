<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import * as Popover from '@openpost/ui/components/popover';
	import Link from '@lucide/svelte/icons/link';

	let url = $state('https://littletram.example/sale');
</script>

<Popover.Root>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline"><Link />{url ? 'Edit link' : 'Add link'}</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content class="grid gap-2">
		<Label for="popover-url">Link</Label>
		<Input id="popover-url" type="url" bind:value={url} />
	</Popover.Content>
</Popover.Root>
