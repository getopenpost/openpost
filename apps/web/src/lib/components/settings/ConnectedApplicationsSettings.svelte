<script lang="ts">
	import { runScopedMutation, throwIfProblem } from '#lib/query/run-mutation.ts';
	import { settleQueryMutationSession } from '#lib/query/authorization-boundary.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		externalApplicationQueryKeys,
		externalInstallationsQueryOptions
	} from '@openpost/query-catalog';
	import { client } from '#lib/api/client.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { externalApplicationQueryAPI } from '#lib/query/external-applications.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Badge } from '@openpost/ui/components/badge';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { components } from '#lib/api/types.js';

	type Installation = components['schemas']['ExternalInstallationResponse'];
	type PendingRevocation = { installationID: string; workspaceID?: string };

	const installationsQuery = createQuery(() =>
		externalInstallationsQueryOptions(externalApplicationQueryAPI)
	);
	const installations = $derived<Installation[]>(
		(installationsQuery.data ?? []).filter((installation) => installation.status === 'active')
	);
	let loading = $derived(installationsQuery.isPending);
	let error = $derived(
		installationsQuery.error
			? toUserMessage(installationsQuery.error, m.settings_panel_load_failed())
			: ''
	);
	let pendingRevocation = $state<PendingRevocation | null>(null);
	let confirmOpen = $state(false);

	function workspaceName(workspaceID: string) {
		return (
			workspaceCtx.workspaces.find((workspace) => workspace.id === workspaceID)?.name ?? workspaceID
		);
	}

	function requestRevocation(installationID: string, workspaceID?: string) {
		pendingRevocation = { installationID, workspaceID };
		confirmOpen = true;
	}

	async function confirmRevocation(): Promise<DestructiveActionOutcome> {
		if (!confirmOpen || !pendingRevocation) return { ok: false };
		const { installationID: id, workspaceID } = pendingRevocation;
		return runScopedMutation({
			context: m.settings_action_failed(),
			run: async ({ session }) => {
				const result = workspaceID
					? await client.DELETE(
							'/external-applications/installations/{id}/workspaces/{workspace_id}',
							{ params: { path: { id, workspace_id: workspaceID } } }
						)
					: await client.DELETE('/external-applications/installations/{id}', {
							params: { path: { id } }
						});
				settleQueryMutationSession(session, result.response);
				throwIfProblem(result, m.settings_action_failed());
				await queryClient.invalidateQueries({
					queryKey: externalApplicationQueryKeys.installations(),
					exact: true
				});
			}
		});
	}
</script>

<section id="connected-applications" class="scroll-mt-24 space-y-3 pt-4">
	<SectionHeader title={m.settings_connected_apps()} />

	{#if error}
		<InlineNotice tone={installationsQuery.data ? 'warning' : 'error'} message={error}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => installationsQuery.refetch()}
					>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if loading}
		<PageLoading layout="list" label={m.common_loading()} items={2} />
	{:else if installationsQuery.data && !installations.length}
		<p class="text-sm text-muted-foreground">{m.settings_connected_apps_empty()}</p>
	{:else if installations.length}
		<ul class="divide-y">
			{#each installations as installation (installation.id)}
				<li class="space-y-3 py-4 text-sm wrap-anywhere first:pt-0 last:pb-0">
					<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
						<h3 class="font-medium" id={'app-' + installation.id}>
							{installation.application_name}
						</h3>
						<Button
							variant="ghost"
							size="sm"
							class="ms-auto text-destructive hover:text-destructive"
							aria-describedby={'app-' + installation.id}
							onclick={() => requestRevocation(installation.id)}
						>
							{m.settings_disconnect()}
						</Button>
					</div>
					<div class="flex flex-wrap gap-1.5">
						{#each installation.scopes.split(/\s+/).filter(Boolean) as scope (scope)}
							<Badge class="max-w-full">{scope}</Badge>
						{/each}
					</div>
					{#if installation.workspace_ids?.length}
						<div>
							<h4 class="text-xs font-medium text-muted-foreground">{m.common_workspaces()}</h4>
							{#each installation.workspace_ids as workspaceID (workspaceID)}
								{@const workspaceLabelID = 'app-' + installation.id + '-' + workspaceID}
								<div class="flex min-h-10 items-center justify-between gap-3">
									<span id={workspaceLabelID}>{workspaceName(workspaceID)}</span>
									<Button
										variant="ghost"
										size="sm"
										aria-describedby={'app-' + installation.id + ' ' + workspaceLabelID}
										onclick={() => requestRevocation(installation.id, workspaceID)}
									>
										{m.common_remove()}
									</Button>
								</div>
							{/each}
						</div>
					{:else}
						<p class="text-sm text-muted-foreground">{m.settings_connected_app_no_workspaces()}</p>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>

<DestructiveConfirmDialog
	bind:open={confirmOpen}
	mark="stop"
	title={pendingRevocation?.workspaceID
		? m.settings_remove_connected_workspace()
		: m.settings_disconnect_app()}
	description={pendingRevocation?.workspaceID
		? m.settings_remove_connected_workspace_body()
		: m.settings_disconnect_app_body()}
	confirmLabel={pendingRevocation?.workspaceID ? m.common_remove() : m.settings_disconnect()}
	onConfirm={confirmRevocation}
/>
