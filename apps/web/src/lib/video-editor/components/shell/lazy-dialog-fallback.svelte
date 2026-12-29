<!--
	Fallback dialog shown while an on-demand editor dialog module is downloading
	or recovering from a failed dynamic import.
-->
<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import DialogLoadingStatus from '#lib/components/dialog-loading-status.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		open,
		loading,
		error,
		onretry,
		ondismiss
	}: {
		open: boolean;
		loading: boolean;
		error: string;
		onretry: () => void;
		ondismiss: () => void;
	} = $props();
</script>

<Dialog.Root
	{open}
	onOpenChange={(nextOpen) => {
		if (!nextOpen) ondismiss();
	}}
>
	<Dialog.Content
		class="video-editor-theme editor-density max-w-sm border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] text-[var(--video-editor-text)]"
		data-density="editor"
		data-lazy-dialog-fallback
	>
		{#if loading}
			<Dialog.Title class="sr-only">{m.common_loading()}</Dialog.Title>
			<DialogLoadingStatus />
		{:else if error}
			<Dialog.Title class="text-sm font-semibold">{m.app_error_title()}</Dialog.Title>
			<InlineNotice tone="error" size="compact" message={error} />
			<div class="flex justify-end gap-2 pt-2">
				<Button size="sm" variant="ghost" onclick={ondismiss}>{m.common_close()}</Button>
				<Button size="sm" onclick={onretry}>{m.common_retry()}</Button>
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>
