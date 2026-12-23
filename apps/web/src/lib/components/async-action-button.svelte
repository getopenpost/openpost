<script lang="ts" module>
	export type AsyncActionState = 'idle' | 'pending' | 'success' | 'error';
</script>

<script lang="ts">
	import { Button, type ButtonProps } from '@openpost/ui/components/button';
	import type { ThemeIconRole } from '@openpost/ui/themes/contracts';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import ActionLabel, { type ActionFace } from './action-label.svelte';

	type Props = Pick<HTMLButtonAttributes, 'class' | 'type' | 'title' | 'disabled' | 'onclick'> &
		Pick<ButtonProps, 'variant' | 'intent' | 'size'> & {
			'data-testid'?: string;
			state?: AsyncActionState;
			label: string;
			pendingLabel?: string;
			successLabel?: string;
			errorLabel?: string;
			icon?: ThemeIconRole;
			announce?: boolean;
			/** Show the icon alone at phone widths, or everywhere. */
			compact?: boolean | 'always';
		};
	let {
		state: actionState = 'idle',
		label,
		pendingLabel = label,
		successLabel = label,
		errorLabel = label,
		icon,
		announce = true,
		compact = false,
		onclick,
		disabled,
		...buttonProps
	}: Props = $props();
	let running = $state(false);
	const displayedState = $derived(running ? 'pending' : actionState);
	const faces: ActionFace[] = $derived([
		{ id: 'idle', label, icon },
		{ id: 'pending', label: pendingLabel, status: 'loading' },
		{ id: 'success', label: successLabel, status: 'success' },
		{ id: 'error', label: errorLabel, status: 'error' }
	]);
	const activeLabel = $derived(faces.find((face) => face.id === displayedState)!.label);

	type ActionEvent = MouseEvent & {
		currentTarget: EventTarget & (HTMLButtonElement | HTMLAnchorElement);
	};
	function isButtonEvent(
		event: ActionEvent
	): event is MouseEvent & { currentTarget: EventTarget & HTMLButtonElement } {
		return event.currentTarget instanceof HTMLButtonElement;
	}

	async function activate(event: ActionEvent) {
		// Guard rapid re-activation (double click, repeat Enter/Space) while the
		// handler is in flight. For `type="submit"` inside a native form this
		// covers the button's own click; an Enter-key submission bypasses button
		// click handlers, so the form's submit handler must gate on the same
		// pending flag the caller passes via `state`.
		if (!isButtonEvent(event)) return;
		if (disabled || running || actionState === 'pending') return;
		running = true;
		try {
			await onclick?.(event);
		} finally {
			running = false;
		}
	}
</script>

<Button
	{...buttonProps}
	{disabled}
	onclick={activate}
	aria-label={activeLabel}
	aria-busy={displayedState === 'pending'}
	aria-disabled={displayedState === 'pending' || disabled || undefined}
	data-state={displayedState}
>
	<ActionLabel {faces} active={displayedState} {compact} />
</Button>
{#if announce}
	<span role="status" aria-live="polite" aria-atomic="true" class="sr-only">
		{displayedState === 'success' || displayedState === 'error' ? activeLabel : ''}
	</span>
{/if}
