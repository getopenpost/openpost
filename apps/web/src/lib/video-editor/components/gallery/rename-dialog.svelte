<!-- One small rename dialog for gallery and media cards. -->
<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { toUserMessage } from '$lib/video-editor/errors';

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

	function onOpenChange(next: boolean): void {
		if (next) {
			draft = name;
			error = '';
		}
	}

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

<Dialog.Root bind:open {onOpenChange}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{m.common_rename()}</Dialog.Title>
		</Dialog.Header>
		<form class="flex flex-col gap-3" onsubmit={submit}>
			<Input
				bind:value={draft}
				maxlength={120}
				aria-label={m.video_editor_library_name()}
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
