<script module lang="ts">
	export type AutomationsTab = 'workflows' | 'runs' | 'templates' | 'connections';
</script>

<script lang="ts">
	import { workflowRunSummariesQueryOptions } from '@openpost/query-catalog';
	import { createQuery } from '@tanstack/svelte-query';
	import PageTabs from '#lib/components/page-tabs.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { runsWaitingForApproval, workflowQueryAPI } from '#lib/query/workflows.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

	let { active }: { active: AutomationsTab } = $props();

	const runs = createQuery(() => ({
		...workflowRunSummariesQueryOptions(workflowQueryAPI, workspaceCtx.currentWorkspace?.id ?? ''),
		enabled: Boolean(workspaceCtx.currentWorkspace?.id)
	}));
	const waiting = $derived(runsWaitingForApproval(runs.data));

	const tabs: { id: AutomationsTab; href: string; label: () => string }[] = [
		{ id: 'workflows', href: '/workflows', label: m.workflows_title },
		{ id: 'runs', href: '/workflows?tab=runs', label: m.workflows_runs },
		{ id: 'templates', href: '/workflows?tab=templates', label: m.common_templates },
		{ id: 'connections', href: '/workflows/connections', label: m.workflows_connections }
	];
</script>

<div class="no-scrollbar overflow-x-auto">
	<PageTabs
		{active}
		label={m.nav_automations()}
		tabs={tabs.map((tab) => ({
			id: tab.id,
			href: tab.href,
			label: tab.label(),
			...(tab.id === 'runs' && {
				count: waiting,
				countLabel: m.nav_waiting_label({ label: tab.label(), count: waiting })
			})
		}))}
	/>
</div>
