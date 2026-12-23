<script lang="ts">
	import { onMount } from 'svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import RegularsInbox from './regulars-inbox.svelte';

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');

	onMount(() => void workspaceCtx.initialize());
</script>

<!-- The period, the open person and a note being written belong to one Workspace. -->
{#key workspaceId}
	<RegularsInbox {workspaceId} />
{/key}
