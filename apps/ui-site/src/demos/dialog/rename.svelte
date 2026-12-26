<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import HeadlineInput from '@openpost/web/lib/components/headline-input.svelte';

	let open = $state(false);
	let name = $state('Autumn sale');
	let next = $state('');

	function save(event: SubmitEvent) {
		event.preventDefault();
		name = next.trim();
		open = false;
	}
</script>

<Dialog.Root bind:open onOpenChange={() => (next = name)}>
	<Dialog.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline">Rename “{name}”</Button>
		{/snippet}
	</Dialog.Trigger>
	<Dialog.Content showCloseButton={false} class="sm:max-w-md">
		<form class="space-y-4" onsubmit={save}>
			<Dialog.Header>
				<Dialog.Title>Rename campaign</Dialog.Title>
				<Dialog.Description>Links keep their numbers.</Dialog.Description>
			</Dialog.Header>
			<HeadlineInput bind:value={next} aria-label="Name" autocomplete="off" required />
			<Dialog.Footer>
				<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
				<Button type="submit" disabled={!next.trim() || next.trim() === name}>Save</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
