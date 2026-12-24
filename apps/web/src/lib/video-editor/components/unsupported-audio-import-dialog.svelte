<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';

	let {
		open = $bindable(false),
		fileName,
		codec,
		ondecision
	}: {
		open?: boolean;
		fileName: string;
		codec: string;
		ondecision: (decision: 'import' | 'cancel') => void;
	} = $props();

	function handleOpenChange(nextOpen: boolean): void {
		open = nextOpen;
		if (!nextOpen) ondecision('cancel');
	}

	function decide(decision: 'import' | 'cancel'): void {
		ondecision(decision);
	}
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
	<Dialog.Content
		class="video-editor-theme w-[calc(100%_-_1rem)] max-w-[480px] border-border bg-popover text-popover-foreground sm:max-w-[480px]"
	>
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2 text-base">
				<ProtectedIcon icon="warning" class="size-4 text-warning-foreground" />
				{m.video_editor_unsupported_audio_title()}
			</Dialog.Title>
			<Dialog.Description class="break-words">
				{m.video_editor_unsupported_audio_description({ fileName, codec })}
				{m.video_editor_unsupported_audio_consequence()}
			</Dialog.Description>
		</Dialog.Header>

		<Dialog.Footer class="mt-5">
			<Button type="button" variant="outline" onclick={() => decide('cancel')}>
				{m.common_cancel()}
			</Button>
			<Button type="button" variant="default" onclick={() => decide('import')}>
				{m.video_editor_unsupported_audio_import_anyway()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
