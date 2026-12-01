<script lang="ts">
	import { onMount } from 'svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import MessagesInbox from './messages-inbox.svelte';

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');

	onMount(() => void workspaceCtx.initialize());
</script>

<!-- Filters, the open conversation and its draft belong to one Workspace; a switch remounts them together. -->
{#key workspaceId}
	<MessagesInbox />
{/key}
