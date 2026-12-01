<script lang="ts">
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
	import {
		completeDestructiveAction,
		type DestructiveActionOutcome
	} from '#lib/destructive-action-outcome.ts';
	import { m } from '#lib/paraglide/messages.js';

	interface Props {
		open?: boolean;
		title: string;
		description: string;
		confirmLabel?: string;
		cancelLabel?: string;
		onConfirm: () => DestructiveActionOutcome | Promise<DestructiveActionOutcome>;
		returnFocus?: HTMLElement | null;
	}

	let {
		open = $bindable(false),
		title,
		description,
		confirmLabel = m.common_delete(),
		cancelLabel = m.common_cancel(),
		onConfirm,
		returnFocus = null
	}: Props = $props();

	let pending = $state(false);
	let failure = $state('');

	$effect(() => {
		if (!open) failure = '';
	});

	async function confirm() {
		if (pending) return;
		pending = true;
		failure = '';
		try {
			const outcome = await onConfirm();
			if (!outcome.ok) {
				failure = outcome.message || m.app_destructive_action_failed();
				return;
			}
			open = false;
			await completeDestructiveAction(outcome, returnFocus);
		} catch (error) {
			failure =
				error instanceof Error && error.message ? error.message : m.app_destructive_action_failed();
		} finally {
			pending = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		aria-busy={pending}
		escapeKeydownBehavior={pending ? 'ignore' : 'close'}
		interactOutsideBehavior={pending ? 'ignore' : 'close'}
		showCloseButton={false}
		class="sm:max-w-md"
	>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>{description}</Dialog.Description>
		</Dialog.Header>
		{#if failure}<InlineNotice tone="error" message={failure} />{/if}
		<Dialog.Footer>
			<Button
				variant="outline"
				class="w-full sm:w-auto"
				disabled={pending}
				onclick={() => (open = false)}
			>
				{cancelLabel}
			</Button>
			<Button variant="destructive" class="w-full sm:w-auto" disabled={pending} onclick={confirm}>
				{#if pending}<ProtectedIcon
						icon="loading"
						class="size-4 animate-spin motion-reduce:animate-none"
					/>{/if}
				{confirmLabel}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
