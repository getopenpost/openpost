<script module lang="ts">
	export type AutomationsTab = 'workflows' | 'runs' | 'templates' | 'connections';
</script>

<script lang="ts">
	import PageTabs from '#lib/components/page-tabs.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let { active }: { active: AutomationsTab } = $props();

	const tabs: { id: AutomationsTab; href: string; label: () => string }[] = [
		{ id: 'workflows', href: '/workflows', label: m.workflows_your_workflows },
		{ id: 'runs', href: '/workflows?tab=runs', label: m.workflows_runs },
		{ id: 'templates', href: '/workflows?tab=templates', label: m.common_start_from_a_template },
		{ id: 'connections', href: '/workflows/connections', label: m.workflows_connections }
	];
</script>

<div class="no-scrollbar overflow-x-auto">
	<PageTabs
		{active}
		label={m.nav_automations()}
		tabs={tabs.map((tab) => ({ id: tab.id, href: tab.href, label: tab.label() }))}
	/>
</div>
