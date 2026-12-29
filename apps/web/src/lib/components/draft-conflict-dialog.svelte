<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import RemoveMark from '#lib/components/remove-mark.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { changedParts } from '#lib/changed-parts.ts';
	import type { DraftConflictProblem } from '#lib/draft-conflict.ts';

	interface Props {
		open?: boolean;
		conflict: DraftConflictProblem | null;
		onReload: () => void | Promise<void>;
		onSaveCopy: () => void | Promise<void>;
		onOverwrite: () => void | Promise<void>;
	}

	let { open = $bindable(false), conflict, onReload, onSaveCopy, onOverwrite }: Props = $props();
	let pendingAction = $state<'reload' | 'copy' | 'overwrite' | ''>('');
	let armed = $state(false);
	$effect(() => {
		if (!open) armed = false;
	});
	const changedDomains = $derived(changedParts(conflict?.conflict.changed_domains ?? []));

	async function run(
		action: 'reload' | 'copy' | 'overwrite',
		callback: () => void | Promise<void>
	) {
		if (pendingAction) return;
		pendingAction = action;
		try {
			await callback();
			open = false;
		} finally {
			pendingAction = '';
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content aria-busy={Boolean(pendingAction)} showCloseButton={false} class="sm:max-w-lg">
		<div class="flex gap-4 max-sm:flex-col">
			<RemoveMark kind="stop" {armed} pending={pendingAction === 'overwrite'} />
			<Dialog.Header class="min-w-0 flex-1">
				<Dialog.Title>{m.draft_conflict_title()}</Dialog.Title>
				<Dialog.Description>{m.draft_conflict_body()}</Dialog.Description>
			</Dialog.Header>
		</div>
		<p class="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
			{m.draft_conflict_changed({ domains: changedDomains })}
			{#if conflict?.conflict.changed_by_name}
				<span class="mt-1 block">
					{m.draft_conflict_changed_by({
						name: conflict.conflict.changed_by_name
					})}
				</span>
			{/if}
		</p>
		<!-- Overwriting discards the other edit, so the choice that loses nothing leads. -->
		<Dialog.Footer class="grid grid-cols-1 min-[24rem]:grid-cols-2 sm:grid sm:grid-cols-2">
			<Button variant="outline" disabled={Boolean(pendingAction)} onclick={() => (open = false)}>
				{m.common_keep_editing()}
			</Button>
			<Button
				variant="outline"
				disabled={Boolean(pendingAction)}
				onclick={() => run('reload', onReload)}
			>
				{#if pendingAction === 'reload'}<ProtectedIcon
						icon="loading"
						class="size-4 animate-spin motion-reduce:animate-none"
					/>{/if}
				{m.draft_conflict_reload()}
			</Button>
			<Button
				variant="destructive"
				disabled={Boolean(pendingAction)}
				onclick={() => run('overwrite', onOverwrite)}
				onpointerenter={() => (armed = true)}
				onpointerleave={() => (armed = false)}
				onfocus={() => (armed = true)}
				onblur={() => (armed = false)}
			>
				{#if pendingAction === 'overwrite'}<ProtectedIcon
						icon="loading"
						class="size-4 animate-spin motion-reduce:animate-none"
					/>{/if}
				{m.draft_conflict_overwrite()}
			</Button>
			<Button disabled={Boolean(pendingAction)} onclick={() => run('copy', onSaveCopy)}>
				{#if pendingAction === 'copy'}<ProtectedIcon
						icon="loading"
						class="size-4 animate-spin motion-reduce:animate-none"
					/>{/if}
				{m.draft_conflict_copy()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
