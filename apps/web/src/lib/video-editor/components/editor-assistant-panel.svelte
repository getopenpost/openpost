<!-- The Assistant rail panel. -->
<script lang="ts">
	import HostedChatPanel from '#lib/editor-agent/hosted-chat-panel.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

	let {
		projectId,
		sessionId
	}: {
		projectId: string;
		sessionId: string | null;
	} = $props();
</script>

<div class="flex h-full min-h-0 flex-col" data-testid="editor-assistant-panel">
	<HostedChatPanel workspaceId={workspaceCtx.currentWorkspace?.id ?? ''} {projectId} {sessionId} />
</div>
