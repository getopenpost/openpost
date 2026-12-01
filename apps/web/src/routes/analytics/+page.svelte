<script lang="ts">
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import AnalyticsDashboard from './analytics-dashboard.svelte';

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
</script>

<!-- Account selection, expanded rows and refreshes belong to one Workspace; a switch remounts them together. -->
{#key workspaceId}
	<AnalyticsDashboard />
{/key}
