<script lang="ts">
	import InlineNotice from '#lib/components/inline-notice.svelte';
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
	let { state, editMode, onStay, onDiscard, onSave }: Props = $props();

	const actionClass =
		'min-h-[var(--theme-control-height)] max-w-full py-1.5 [@media(pointer:coarse)]:min-h-11';
</script>

<Dialog.Root
	open={state !== null}
	onOpenChange={(open) => {
		if (!open && state && !state.intent) onStay();
	}}
>
	<Dialog.Content class="wrap-anywhere sm:max-w-lg" data-testid="composer-workspace-switch-dialog">
		<Dialog.Header>
			<Dialog.Title>{m.compose_workspace_switch_title()}</Dialog.Title>
			<Dialog.Description>
				{m.compose_workspace_switch_body({
					workspace: state?.toWorkspaceName ?? ''
				})}
			</Dialog.Description>
		</Dialog.Header>
		{#if state?.error}
			<InlineNotice tone="error" message={state.error} />
		{/if}
		<Dialog.Footer>
			<Button
				multiline
				class={cn(actionClass, 'sm:me-auto')}
				type="button"
				variant="outline"
				onclick={onStay}
				disabled={Boolean(state?.intent)}
			>
				{m.compose_workspace_switch_stay()}
			</Button>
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
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
