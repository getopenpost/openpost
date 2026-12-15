<script lang="ts">
	import { fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The one save control for settings forms that hold identity or credentials.
	 * It appears only while the form differs from what is saved, says why Save
	 * is unavailable when the form is invalid, and offers Discard.
	 */
	interface Props {
		dirty: boolean;
		saving?: boolean;
		/** Why the form cannot be saved yet. Disables Save and replaces the status line. */
		invalidReason?: string;
		label?: string;
		savingLabel?: string;
		type?: 'button' | 'submit';
		onSave?: (event: MouseEvent) => void | Promise<void>;
		onDiscard?: () => void;
	}

	let {
		dirty,
		saving = false,
		invalidReason = '',
		label = m.common_save_changes(),
		savingLabel = m.common_saving(),
		type = 'button',
		onSave,
		onDiscard
	}: Props = $props();

	const visible = $derived(dirty || saving);
</script>

{#if visible}
	<div
		data-slot="settings-save-bar"
		class="sticky bottom-4 z-20 mt-6 max-md:bottom-[calc(var(--mobile-bottom-nav-clearance,0px)+1rem)]"
		transition:fly={{ y: 12, duration: prefersReducedMotion.current ? 0 : 200, easing: cubicOut }}
	>
		<div
			class="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-lg border bg-popover px-4 py-3 text-popover-foreground shadow-lg"
		>
			<p
				class={[
					'min-w-0 flex-1 basis-48 text-sm',
					invalidReason ? 'text-destructive' : 'text-muted-foreground'
				]}
				role="status"
				aria-live="polite"
			>
				{invalidReason || m.common_unsaved_changes()}
			</p>
			<div class="flex shrink-0 items-center gap-2">
				{#if onDiscard}
					<Button type="button" variant="ghost" disabled={saving} onclick={onDiscard}>
						{m.settings_backup_discard()}
					</Button>
				{/if}
				<AsyncActionButton
					{type}
					{label}
					pendingLabel={savingLabel}
					icon="save"
					state={saving ? 'pending' : 'idle'}
					disabled={saving || Boolean(invalidReason)}
					onclick={onSave}
				/>
			</div>
		</div>
	</div>
{/if}
