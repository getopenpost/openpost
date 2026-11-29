<!--
	The Assistant rail panel. Voice and music generation live in Media > Generate; when the
	Assistant cannot run, it points there because generation works on this device without it.
-->
<script lang="ts">
	import HostedChatPanel from '$lib/editor-agent/hosted-chat-panel.svelte';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { getEditorShell } from '$lib/video-editor/shell/editor-shell.svelte';

	let {
		projectId,
		sessionId
	}: {
		projectId: string;
		sessionId: string | null;
	} = $props();

	const shell = getEditorShell();
</script>

<div class="flex h-full min-h-0 flex-col" data-testid="editor-assistant-panel">
	<HostedChatPanel
		workspaceId={workspaceCtx.currentWorkspace?.id ?? ''}
		{projectId}
		{sessionId}
		ongenerate={() => shell.layout.openLeftPanel('generate')}
	/>
</div>
