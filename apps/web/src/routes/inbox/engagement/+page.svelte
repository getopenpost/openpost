<script lang="ts">
	import { onMount } from 'svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import EngagementInbox from './engagement-inbox.svelte';

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');

	onMount(() => void workspaceCtx.initialize());
</script>

<!-- Filters, drafts and the active item belong to one Workspace; a switch remounts them together. -->
{#key workspaceId}
	<EngagementInbox {workspaceId} />
{/key}
