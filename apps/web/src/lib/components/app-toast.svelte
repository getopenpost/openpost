<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toast } from 'svelte-sonner';

	interface Props {
		message: string;
		/** A second line, for the few messages that need one. */
		description?: string;
		/** Omit when the message follows live state, such as a failed background refresh. */
		onDismiss?: () => void;
		tone?: 'neutral' | 'success' | 'warning' | 'error';
		/** Errors and warnings stay until they are used, dismissed or out of date. */
		persistent?: boolean;
		actionLabel?: string;
		actionHref?: string;
		onAction?: () => void;
	}

	let {
		message,
		description,
		onDismiss,
		tone = 'neutral',
		actionLabel,
		persistent = tone === 'error' || tone === 'warning',
		actionHref,
		onAction
	}: Props = $props();

	$effect(() => {
		// Closing a replaced toast also reports a dismissal, which would clear the message that
		// replaced it.
		let current = true;
		const dismissed = () => {
			if (current) onDismiss?.();
			current = false;
		};
		const run = onAction;
		const action = actionLabel
			? {
					label: actionLabel,
					onClick: () => {
						dismissed();
						if (actionHref) void goto(resolveAppPath(actionHref));
						else run?.();
					}
				}
			: undefined;
		const data = {
			action,
			description,
			onDismiss: dismissed,
			onAutoClose: dismissed,
			closeButton: persistent || undefined,
			duration: persistent ? Infinity : undefined
		};
		const id =
			tone === 'success'
				? toast.success(message, data)
				: tone === 'error'
					? toast.error(message, data)
					: tone === 'warning'
						? toast.warning(message, data)
						: toast(message, data);
		// State read during teardown is the state before this update, so dismissing right here would
		// overwrite a toast that was added in the same update.
		return () => {
			current = false;
			queueMicrotask(() => toast.dismiss(id));
		};
	});
</script>
