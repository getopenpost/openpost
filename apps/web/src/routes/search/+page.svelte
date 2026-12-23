<script lang="ts">
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import SearchResults from './search-results.svelte';

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
</script>

<!-- Results and opened items belong to one Workspace. -->
{#key workspaceId}
	<SearchResults {workspaceId} />
{/key}
