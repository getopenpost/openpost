<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import DestructiveConfirmDialog from '@openpost/web/lib/components/destructive-confirm-dialog.svelte';

	let open = $state(false);
	let trigger = $state<HTMLElement | null>(null);

	async function remove() {
		await new Promise((done) => setTimeout(done, 900));
		return { ok: true };
	}
</script>

<Button bind:ref={trigger} variant="outline" onclick={() => (open = true)}>Delete picture</Button>
<DestructiveConfirmDialog
	bind:open
	title="Delete “Green cup”?"
	description="Two drafts use this picture. They keep their text."
	onConfirm={remove}
	returnFocus={trigger}
/>
