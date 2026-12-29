<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';

	let {
		open = $bindable(),
		conflictError,
		conflictBusy,
		reloadServerVersion,
		saveConflictAsCopy
	}: {
		open: boolean;
		conflictError: string;
		conflictBusy: boolean;
		reloadServerVersion: () => Promise<void>;
		saveConflictAsCopy: () => Promise<void>;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{m.image_editor_conflict_title()}</Dialog.Title>
			<Dialog.Description>{m.image_editor_conflict_body()}</Dialog.Description>
		</Dialog.Header>
		<p class="text-sm text-muted-foreground">
			{m.image_editor_conflict_reload_preserves_copy()}
		</p>
		{#if conflictError}
			<p class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm" role="alert">
				{conflictError}
			</p>
		{/if}
		<div class="grid gap-2">
			<Button onclick={reloadServerVersion} disabled={conflictBusy}>
				{conflictBusy ? m.image_editor_conflict_preserving() : m.image_editor_reload_server()}
			</Button>

			<Button variant="outline" onclick={saveConflictAsCopy} disabled={conflictBusy}
				>{m.image_editor_save_copy()}</Button
			>

			<Button variant="ghost" disabled={conflictBusy} onclick={() => (open = false)}
				>{m.image_editor_continue_local()}</Button
			>
		</div>
	</Dialog.Content>
</Dialog.Root>
