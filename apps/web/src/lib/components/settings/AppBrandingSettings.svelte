<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { appBrandingQueryKey, type AppBrandingSettings } from '@openpost/query-catalog';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { workspaceAppBrandingOptions } from '#lib/query/app-branding.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { throwIfProblem } from '#lib/query/run-mutation.ts';
	import { client } from '#lib/api/client.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { showToast } from '#lib/toast.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import Editor, { type AppBrandingSave } from './app-branding-editor.svelte';

	/**
	 * Organization branding: one name and one square logo that replace OpenPost
	 * in every workspace of the organization when switched on. Only
	 * organization owners and admins see or change it.
	 */
	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const query = createQuery(() => workspaceAppBrandingOptions(workspaceID));

	// The form restarts from the server after every save or workspace switch.
	let version = $state(0);

	async function save(settings: AppBrandingSettings, body: AppBrandingSave) {
		const session = captureQueryMutationSession();
		const target = workspaceID;
		const result = await client.PUT('/app-branding/{workspace_id}', {
			params: { path: { workspace_id: target } },
			body: { expected_revision: settings.revision, ...body }
		});
		throwIfProblem(result, m.app_branding_save_error());
		const data = result.data;
		if (!data) throw new Error(m.app_branding_save_error());
		if (!queryMutationSessionIsCurrent(session)) return;
		// Every workspace in the organization shows the same branding.
		const affected = [
			...new Set([
				target,
				...workspaceCtx.workspaces
					.filter((w) => w.organization_id === settings.organization_id)
					.map((w) => w.id)
			])
		];
		const current = await reconcileQueryMutation(queryClient, session, {
			cancel: affected.map((id) => ({ queryKey: appBrandingQueryKey(id) })),
			reconcile: () => queryClient.setQueryData(appBrandingQueryKey(target), data),
			invalidate: affected
				.filter((id) => id !== target)
				.map((id) => ({ queryKey: appBrandingQueryKey(id), refetchType: 'none' as const }))
		});
		if (!current) return;
		version++;
		showToast(m.app_branding_saved(), 'success');
	}
</script>

{#if query.isError}
	<InlineNotice tone="error" message={m.app_branding_load_error()}>
		{#snippet actions()}
			<Button variant="outline" size="sm" onclick={() => void query.refetch()}
				>{m.common_retry()}</Button
			>
		{/snippet}
	</InlineNotice>
{:else if query.isPending}
	<PageLoading layout="sections" label={m.common_loading()} />
{:else if query.data?.can_manage}
	{@const settings = query.data}
	{#key `${workspaceID}:${version}`}
		<Editor {settings} onSave={(body) => save(settings, body)} />
	{/key}
{/if}
