<script lang="ts">
	import type { ComposerWorkspaceSwitchState } from '#lib/composer/session.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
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
	let { state, editMode, onStay, onDiscard, onSave }: Props = $props();

	const actionClass = 'min-h-11 max-w-full py-1.5 md:min-h-[var(--theme-control-height)]';
</script>

<Dialog.Root
	open={state !== null}
	onOpenChange={(open) => {
		if (!open && state && !state.intent) onStay();
	}}
>
	<Dialog.Content
		class="p-3 wrap-anywhere sm:max-w-lg sm:p-4"
		data-testid="composer-workspace-switch-dialog"
	>
		<Dialog.Header>
			<Dialog.Title>{m.compose_workspace_switch_title()}</Dialog.Title>
			<Dialog.Description>
				{m.compose_workspace_switch_body({
					workspace: state?.toWorkspaceName ?? ''
				})}
			</Dialog.Description>
		</Dialog.Header>
		{#if state?.error}
			<p class="text-sm text-destructive" role="alert">{state.error}</p>
		{/if}
		<Dialog.Footer class="sm:flex-wrap sm:justify-between">
			<Button
				multiline
				class={actionClass}
				type="button"
				variant="ghost"
				onclick={onStay}
				disabled={Boolean(state?.intent)}
			>
				{m.compose_workspace_switch_stay()}
			</Button>
			<div class="flex max-w-full flex-col-reverse gap-2 sm:flex-row sm:flex-wrap">
				<Button
					multiline
					class={actionClass}
					type="button"
					variant="destructive"
					onclick={onDiscard}
					disabled={Boolean(state?.intent)}
				>
					{m.compose_workspace_switch_discard()}
				</Button>
				<Button
					multiline
					class={actionClass}
					type="button"
					onclick={onSave}
					disabled={Boolean(state?.intent)}
					aria-busy={state?.intent === 'save'}
				>
					{#if state?.intent === 'save'}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{/if}
					{editMode ? m.common_save_changes() : m.common_save_draft()}
				</Button>
			</div>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
