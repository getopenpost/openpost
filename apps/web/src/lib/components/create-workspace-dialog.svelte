<script lang="ts">
	import { onDestroy } from 'svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { workspaceCreationAttempt } from '#lib/query/create-workspace.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { get } from 'svelte/store';
	import { workspaceCreationCachePlan } from '@openpost/query-catalog';
	import { executeQueryCachePlan } from '#lib/query/cache-plan.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { m } from '#lib/paraglide/messages.js';

	interface Props {
		open?: boolean;
	}

	let { open = $bindable(false) }: Props = $props();
	let workspaceName = $state('');
	let error = $state('');
	let pending = $state(false);
	let requestSequence = 0;
	let active = true;
	const nameLimit = 100;
	const name = $derived(workspaceName.trim());
	const nameError = $derived.by(() => {
		if (!name) return m.settings_workspace_name_required();
		const count = Array.from(name).length;
		return count > nameLimit ? `${m.compose_character_limits()}: ${count}/${nameLimit}` : '';
	});
	const canCreate = $derived(!nameError && !pending);
	let submit = workspaceCreationAttempt();

	function reset() {
		submit = workspaceCreationAttempt();
		workspaceName = '';
		error = '';
	}

	function handleOpenChange(isOpen: boolean) {
		if (!isOpen && pending) return;
		open = isOpen;
		if (!isOpen) reset();
	}

	function close() {
		handleOpenChange(false);
	}

	// fallow-ignore-next-line complexity -- pre-existing hotspot (23/22 on main); this change only adds straight-line selection currency.
	async function createWorkspace(event: SubmitEvent) {
		event.preventDefault();
		if (!canCreate) return;

		pending = true;
		error = '';
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) {
			pending = false;
			return;
		}
		const sequence = ++requestSequence;
		const isSameActor = () => get(auth).user?.id === actorID;
		const isCurrentRequest = () => active && sequence === requestSequence && open && isSameActor();
		// Workspace selection must survive dialog unmount: bootstrap invalidations can
		// remount this dialog mid-flight (firing onDestroy with the dialog still open),
		// and aborting selection then leaves the workspace created server-side while the
		// UI silently keeps the old one. Dialog chrome (close, error, pending) stays
		// gated on isCurrentRequest; only the store selection uses the actor check.
		const isSelectionCurrent = () => isSameActor();
		try {
			const organizationID = workspaceCtx.currentWorkspace?.organization_id?.trim() ?? '';
			const { data, error: responseError } = await submit(actorID, name, organizationID);
			if (responseError || !data?.id) {
				throw new Error(responseError?.detail || m.onboarding_create_failed());
			}
			if (!isSameActor()) return;
			await executeQueryCachePlan(queryClient, workspaceCreationCachePlan());
			const projection = auth.captureUserProjection(actorID);
			if (!projection) return;
			const bootstrap = await workspaceCtx.loadWorkspaces(data.id, {
				selectionIsCurrent: isSelectionCurrent
			});
			if (!isSameActor() || !auth.projectBootstrap(bootstrap, projection)) return;
			if (!isCurrentRequest()) return;
			open = false;
			reset();
		} catch (cause) {
			if (isCurrentRequest()) {
				error =
					cause instanceof Error && cause.message ? cause.message : m.onboarding_create_failed();
			}
		} finally {
			if (isCurrentRequest()) pending = false;
		}
	}

	$effect(() => {
		if (open) return;
		requestSequence += 1;
		pending = false;
	});

	onDestroy(() => {
		active = false;
		requestSequence += 1;
	});
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
	<Dialog.Content aria-busy={pending} showCloseButton={false}>
		<form onsubmit={createWorkspace} class="space-y-4">
			<Dialog.Header>
				<Dialog.Title>{m.common_create_workspace()}</Dialog.Title>
				<Dialog.Description>{m.onboarding_workspace_hint()}</Dialog.Description>
			</Dialog.Header>

			<FormField
				id="new-workspace-name"
				label={m.common_workspace_name()}
				error={nameError}
				touched={Boolean(workspaceName)}
				required
			>
				{#snippet children({ id, describedBy, invalid })}
					<Input
						{id}
						class="max-md:min-h-11"
						aria-describedby={describedBy}
						aria-invalid={invalid}
						bind:value={workspaceName}
						placeholder={m.onboarding_workspace_placeholder()}
						disabled={pending}
						autocomplete="off"
						autofocus
						required
					/>
				{/snippet}
			</FormField>

			{#if error}
				<InlineNotice tone="error" size="compact" message={error} />
			{/if}

			<Dialog.Footer class="flex-row flex-wrap justify-end">
				<Button type="button" variant="ghost" disabled={pending} onclick={close}>
					{m.common_cancel()}
				</Button>
				<Button type="submit" class="gap-2 max-sm:grow" disabled={!canCreate}>
					{#if pending}<ProtectedIcon
							icon="loading"
							class="size-4 animate-spin motion-reduce:animate-none"
						/>{/if}
					{m.common_create_workspace()}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
