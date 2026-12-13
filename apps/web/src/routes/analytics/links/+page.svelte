<script lang="ts">
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import LinkLibrary from '#lib/tracked-links/link-library.svelte';

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
</script>

<!-- Search, selections and open dialogs belong to one Workspace. -->
{#key workspaceId}
	<LinkLibrary {workspaceId} />
{/key}
