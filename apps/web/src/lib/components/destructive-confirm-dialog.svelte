<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import type { Snippet } from 'svelte';
	import RemoveMark from '#lib/components/remove-mark.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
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
		/** `trash` for deletions. `stop` for access and settings, which nothing throws away. */
		mark?: 'trash' | 'stop';
		/** Replaces the mark with a drawing of what is removed. Told while Confirm has attention. */
		stage?: Snippet<[{ armed: boolean; pending: boolean }]>;
	}

	let {
		open = $bindable(false),
		title,
		description,
		confirmLabel = m.common_delete(),
		cancelLabel = m.common_cancel(),
		onConfirm,
		returnFocus = null,
		mark = 'trash',
		stage
	}: Props = $props();

	let pending = $state(false);
	let failure = $state('');
	let hovered = $state(false);
	let focused = $state(false);
	const armed = $derived(hovered || focused);

	$effect(() => {
		if (open) return;
		failure = '';
		hovered = focused = false;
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
		{@render stage?.({ armed, pending })}
		<div class={['flex gap-4', !stage && 'max-sm:flex-col']}>
			{#if !stage}<RemoveMark kind={mark} {armed} {pending} />{/if}
			<Dialog.Header class="min-w-0 flex-1">
				<Dialog.Title>{title}</Dialog.Title>
				<Dialog.Description>{description}</Dialog.Description>
			</Dialog.Header>
		</div>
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
			<Button
				variant="destructive"
				class="w-full sm:w-auto"
				disabled={pending}
				onclick={confirm}
				onpointerenter={() => (hovered = true)}
				onpointerleave={() => (hovered = false)}
				onfocus={() => (focused = true)}
				onblur={() => (focused = false)}
			>
				{#if pending}<ProtectedIcon
						icon="loading"
						class="size-4 animate-spin motion-reduce:animate-none"
					/>{/if}
				{confirmLabel}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
