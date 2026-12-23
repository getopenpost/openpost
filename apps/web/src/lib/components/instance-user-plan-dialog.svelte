<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import type { components } from '#lib/api/types.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as Select from '@openpost/ui/components/select';
	import { Label } from '@openpost/ui/components/label';
	import { m } from '#lib/paraglide/messages.js';
	import { client } from '#lib/api/client.ts';
	import {
		adminQueryKeys,
		isAccountFeaturesQueryKey,
		isBillingStatusQueryKey,
		isWorkspaceSetupQueryKey,
		organizationQueryKeys,
		publicProfileQueryKeys
	} from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import { auth } from '#lib/stores/auth.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';

	type InstanceUser = components['schemas']['InstanceUserResponse'];

	interface Props {
		open: boolean;
		user: InstanceUser | null;
		onOpenChange: (open: boolean) => void;
	}

	const planOptions = [
		{
			value: 'founder',
			label: m.settings_plan_founder(),
			description: m.settings_plan_founder_description()
		},
		{
			value: 'team',
			label: m.settings_plan_team(),
			description: m.settings_plan_team_description()
		},
		{
			value: 'agency',
			label: m.settings_plan_agency(),
			description: m.settings_plan_agency_description()
		}
	];

	let { open, user, onOpenChange }: Props = $props();

	let selectedPlan = $state('');
	let saving = $state(false);
	let error = $state('');
	let success = $state(false);
	let closeTimer: ReturnType<typeof setTimeout> | undefined;
	let requestSequence = 0;

	const currentPlanIDs = $derived(user?.plan_ids ?? []);
	const currentPlan = $derived(currentPlanIDs.length > 0 ? currentPlanIDs[0] : '');
	const selectedPlanLabel = $derived(
		planOptions.find((p) => p.value === selectedPlan)?.label ??
			m.settings_instance_select_plan_placeholder()
	);

	function handleOpenChange(isOpen: boolean) {
		if (!isOpen) {
			requestSequence += 1;
			if (closeTimer !== undefined) clearTimeout(closeTimer);
			closeTimer = undefined;
			selectedPlan = '';
			saving = false;
			error = '';
			success = false;
		}
		onOpenChange(isOpen);
	}

	async function reconcilePlanChange(actorID: string) {
		if (!actorID || get(auth).user?.id !== actorID) return;
		queryClient.removeQueries({ queryKey: publicProfileQueryKeys.all() });
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: adminQueryKeys.usersRoot() }),
			queryClient.invalidateQueries({
				predicate: (query) => isAccountFeaturesQueryKey(query.queryKey)
			}),
			queryClient.invalidateQueries({
				predicate: (query) => isBillingStatusQueryKey(query.queryKey)
			}),
			queryClient.invalidateQueries({
				predicate: (query) => isWorkspaceSetupQueryKey(query.queryKey)
			}),
			queryClient.invalidateQueries({
				queryKey: organizationQueryKeys.instanceAuditRoot()
			})
		]);
	}

	async function savePlan() {
		if (!user || !selectedPlan) return;
		const targetUser = user;
		const actorID = get(auth).user?.id ?? '';
		const sequence = ++requestSequence;

		saving = true;
		error = '';
		success = false;

		try {
			const { error: apiError } = await client.PUT('/admin/users/{user_id}/plan', {
				params: { path: { user_id: targetUser.id } },
				body: { plan_id: selectedPlan }
			});
			if (apiError) {
				throw new Error(apiError.detail?.trim() || m.settings_instance_change_plan_failed());
			}
			await reconcilePlanChange(actorID);
			if (sequence !== requestSequence || !open || user?.id !== targetUser.id) return;
			success = true;
			closeTimer = setTimeout(() => {
				closeTimer = undefined;
				handleOpenChange(false);
			}, 1000);
		} catch (cause) {
			if (sequence === requestSequence && user?.id === targetUser.id) {
				error = toUserMessage(cause, m.settings_instance_change_plan_failed());
			}
		} finally {
			if (sequence === requestSequence && user?.id === targetUser.id) saving = false;
		}
	}

	async function removePlan(): Promise<DestructiveActionOutcome> {
		if (!user) return { ok: false };
		const targetUser = user;
		const actorID = get(auth).user?.id ?? '';
		const sequence = ++requestSequence;

		saving = true;
		error = '';
		success = false;

		try {
			const { error: apiError } = await client.PUT('/admin/users/{user_id}/plan', {
				params: { path: { user_id: targetUser.id } },
				body: { plan_id: '' }
			});
			if (apiError) {
				throw new Error(apiError.detail?.trim() || m.settings_instance_change_plan_failed());
			}
			await reconcilePlanChange(actorID);
			if (sequence !== requestSequence || !open || user?.id !== targetUser.id) return { ok: true };
			success = true;
			closeTimer = setTimeout(() => {
				closeTimer = undefined;
				handleOpenChange(false);
			}, 1000);
			return { ok: true };
		} catch (cause) {
			return {
				ok: false,
				message: toUserMessage(cause, m.settings_instance_change_plan_failed())
			};
		} finally {
			if (sequence === requestSequence && user?.id === targetUser.id) saving = false;
		}
	}

	let confirmRemove = $state(false);

	onDestroy(() => {
		requestSequence += 1;
		if (closeTimer !== undefined) clearTimeout(closeTimer);
	});
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>
				{m.settings_instance_change_plan_user({
					user: user?.display_name?.trim() || user?.email || ''
				})}
			</Dialog.Title>
			<Dialog.Description>{m.settings_instance_change_plan_body()}</Dialog.Description>
		</Dialog.Header>

		<div class="space-y-4">
			{#if currentPlan}
				<div class="flex items-center gap-2">
					<span class="text-sm text-muted-foreground">{m.settings_current_plan()}:</span>
					<Badge tone="info">
						{planOptions.find((p) => p.value === currentPlan)?.label || currentPlan}
					</Badge>
				</div>
			{:else}
				<p class="text-sm text-muted-foreground">
					{m.settings_instance_no_plan_assigned()}
				</p>
			{/if}

			<div class="space-y-2">
				<Label for="plan-select">{m.settings_instance_select_plan()}</Label>
				<Select.Root type="single" bind:value={selectedPlan}>
					<Select.Trigger id="plan-select" class="w-full">
						{selectedPlanLabel}
					</Select.Trigger>
					<Select.Content>
						{#each planOptions as plan (plan.value)}
							<Select.Item value={plan.value} label={plan.label}>
								<div class="flex flex-col">
									<span>{plan.label}</span>
									<span class="text-xs text-muted-foreground">{plan.description}</span>
								</div>
							</Select.Item>
						{/each}
					</Select.Content>
				</Select.Root>
			</div>

			{#if error}
				<InlineNotice tone="error" message={error} />
			{/if}

			{#if success}
				<div class="flex items-center gap-2 text-sm text-success">
					<ThemeIcon role="check" class="size-4" />
					{m.settings_instance_plan_changed()}
				</div>
			{/if}
		</div>

		<Dialog.Footer>
			{#if currentPlan}
				<Button
					variant="ghost"
					onclick={() => (confirmRemove = true)}
					disabled={saving || success}
					class="text-destructive sm:me-auto"
				>
					{#if saving}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{/if}
					{m.settings_instance_remove_plan()}
				</Button>
			{/if}
			<Button variant="outline" onclick={() => handleOpenChange(false)} disabled={saving}>
				{m.common_cancel()}
			</Button>
			<Button onclick={savePlan} disabled={!selectedPlan || saving || success}>
				{#if saving}
					<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{/if}
				{m.settings_instance_apply_plan()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<DestructiveConfirmDialog
	bind:open={confirmRemove}
	mark="stop"
	title={m.settings_instance_remove_plan_title({
		user: user?.display_name?.trim() || user?.email || ''
	})}
	description={m.settings_instance_remove_plan_help()}
	confirmLabel={m.settings_instance_remove_plan()}
	onConfirm={removePlan}
/>
