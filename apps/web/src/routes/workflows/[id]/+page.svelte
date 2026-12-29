<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		workflowQueryOptions,
		workflowConnectionsQueryOptions,
		workspaceAccountsQueryOptions
	} from '@openpost/query-catalog';
	import { workflowQueryAPI } from '#lib/query/workflows.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import Editor from '#lib/workflows/editor.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const workflowQuery = createQuery(() =>
		workflowQueryOptions(workflowQueryAPI, workspaceID, page.params.id ?? '')
	);
	const accountsQuery = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceID));
	const connectionsQuery = createQuery(() => ({
		...workflowConnectionsQueryOptions(workflowQueryAPI, workspaceID),
		enabled: Boolean(workspaceID) && workspaceCtx.currentWorkspace?.role !== 'viewer'
	}));
	const error = $derived(workflowQuery.error || accountsQuery.error || connectionsQuery.error);
	// Read every observer before combining states, so faster responses remain subscribed.
	const loading = $derived(
		[
			workflowQuery.isPending,
			accountsQuery.isPending,
			connectionsQuery.isPending && workspaceCtx.currentWorkspace?.role !== 'viewer'
		].some(Boolean)
	);
</script>

<svelte:head><title>{m.nav_automations()} · {appBranding.profile.display_name}</title></svelte:head>
{#if workflowQuery.data && !loading}
	{#key `${workspaceID}:${workflowQuery.data.id}`}<Editor
			initial={workflowQuery.data}
			accounts={accountsQuery.data ?? []}
			connections={connectionsQuery.data ?? []}
			startInRuns={page.url.searchParams.get('view') === 'runs'}
		/>{/key}
{:else}<PageContainer title={m.nav_automations()} loading={loading && !error}
		>{#if error}<InlineNotice
				tone="error"
				message={toUserMessage(error, m.workflows_load_failed())}
			/>{/if}<Button variant="outline" href="/workflows">{m.workflows_back()}</Button
		></PageContainer
	>{/if}
