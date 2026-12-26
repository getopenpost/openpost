<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import DestructiveConfirmDialog from '@openpost/web/lib/components/destructive-confirm-dialog.svelte';

	let open = $state(false);
	let trigger = $state<HTMLElement | null>(null);
	let tries = 0;

	async function disconnect() {
		await new Promise((done) => setTimeout(done, 900));
		tries += 1;
		return tries % 2 ? { ok: false, message: 'Threads did not answer. Try again.' } : { ok: true };
	}
</script>

<Button bind:ref={trigger} variant="outline" onclick={() => (open = true)}
	>Disconnect Threads</Button
>
<DestructiveConfirmDialog
	bind:open
	mark="stop"
	title="Disconnect Threads?"
	description="Scheduled posts will skip it. Posts already there stay up."
	confirmLabel="Disconnect"
	onConfirm={disconnect}
	returnFocus={trigger}
/>
