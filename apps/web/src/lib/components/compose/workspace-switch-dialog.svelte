<script lang="ts">
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import RemoveMark from '#lib/components/remove-mark.svelte';
	import type { ComposerWorkspaceSwitchState } from '#lib/composer/session.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { cn } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';

	interface Props {
		/** The pending switch; the dialog is open while one exists. */
		state: ComposerWorkspaceSwitchState | null;
		editMode: boolean;
		onStay: () => void;
		onDiscard: () => void;
		onSave: () => void | Promise<void>;
	}

	// Asks whether to save, discard, or keep editing before the Workspace changes.
	let { state: request, editMode, onStay, onDiscard, onSave }: Props = $props();
	let armed = $state(false);
	$effect(() => {
		if (!request) armed = false;
	});

	const actionClass =
		'min-h-[var(--theme-control-height)] max-w-full py-1.5 [@media(pointer:coarse)]:min-h-11';
</script>

<Dialog.Root
	open={request !== null}
	onOpenChange={(open) => {
		if (!open && request && !request.intent) onStay();
	}}
>
	<Dialog.Content class="wrap-anywhere sm:max-w-lg" data-testid="composer-workspace-switch-dialog">
		<div class="flex gap-4 max-sm:flex-col">
			<RemoveMark kind="stop" {armed} pending={request?.intent === 'discard'} />
			<Dialog.Header class="min-w-0 flex-1 pe-8">
				<Dialog.Title>{m.compose_workspace_switch_title()}</Dialog.Title>
				<Dialog.Description>
					{m.compose_workspace_switch_body({
						workspace: request?.toWorkspaceName ?? ''
					})}
				</Dialog.Description>
			</Dialog.Header>
		</div>
		{#if request?.error}
			<InlineNotice tone="error" message={request.error} />
		{/if}
		<Dialog.Footer>
			<Button
				multiline
				class={cn(actionClass, 'sm:me-auto')}
				type="button"
				variant="outline"
				onclick={onStay}
				disabled={Boolean(request?.intent)}
			>
				{m.compose_workspace_switch_stay()}
			</Button>
			<Button
				multiline
				class={actionClass}
				type="button"
				variant="destructive"
				onclick={onDiscard}
				onpointerenter={() => (armed = true)}
				onpointerleave={() => (armed = false)}
				onfocus={() => (armed = true)}
				onblur={() => (armed = false)}
				disabled={Boolean(request?.intent)}
			>
				{m.compose_workspace_switch_discard()}
			</Button>
			<Button
				multiline
				class={actionClass}
				type="button"
				onclick={onSave}
				disabled={Boolean(request?.intent)}
				aria-busy={request?.intent === 'save'}
			>
				{#if request?.intent === 'save'}
					<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{/if}
				{editMode ? m.common_save_changes() : m.common_save_draft()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
