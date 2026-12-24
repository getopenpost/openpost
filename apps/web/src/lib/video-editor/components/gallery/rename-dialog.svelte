<!-- One small rename dialog for gallery and media cards. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { toUserMessage } from '#lib/errors.ts';

	let {
		open = $bindable(false),
		name,
		onrename
	}: {
		open?: boolean;
		name: string;
		onrename: (name: string) => void | Promise<void>;
	} = $props();

	let draft = $state('');
	let error = $state('');
	let busy = $state(false);

	// Callers open the dialog through `open`, which never reaches `onOpenChange`.
	$effect.pre(() => {
		if (!open) return;
		draft = untrack(() => name);
		error = '';
	});

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		const next = draft.trim();
		if (!next || busy) return;
		busy = true;
		try {
			await onrename(next);
			open = false;
		} catch (cause) {
			error = toUserMessage(cause, m.common_rename_failed());
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{m.common_rename()}</Dialog.Title>
		</Dialog.Header>
		<form class="flex flex-col gap-3" onsubmit={submit}>
			<Input
				bind:value={draft}
				maxlength={120}
				aria-label={m.media_sort_name()}
				aria-invalid={error ? true : undefined}
				autofocus
			/>
			{#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)}
					>{m.common_cancel()}</Button
				>
				<Button type="submit" disabled={busy || !draft.trim()}>{m.common_save()}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
