<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import RemoveMark from '@openpost/web/lib/components/remove-mark.svelte';

	let open = $state(false);
	let armed = $state(false);
</script>

<Dialog.Root bind:open>
	<Dialog.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="destructive">Delete post</Button>
		{/snippet}
	</Dialog.Trigger>
	<Dialog.Content showCloseButton={false} class="sm:max-w-md">
		<div class="flex gap-4 max-sm:flex-col">
			<RemoveMark {armed} />
			<Dialog.Header class="min-w-0 flex-1">
				<Dialog.Title>Delete “Print sale opens Friday”?</Dialog.Title>
				<Dialog.Description>
					It will not go out on Friday at 9:00. You cannot undo this.
				</Dialog.Description>
			</Dialog.Header>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
			<Button
				variant="destructive"
				onclick={() => (open = false)}
				onpointerenter={() => (armed = true)}
				onpointerleave={() => (armed = false)}>Delete</Button
			>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
