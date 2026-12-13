<script lang="ts">
	import { page } from '$app/state';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import LinkDetail from '#lib/tracked-links/link-detail.svelte';

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const linkId = $derived(page.params.id ?? '');
</script>

{#key `${workspaceId}:${linkId}`}
	<LinkDetail {workspaceId} {linkId} />
{/key}
