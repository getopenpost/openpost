<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { assistantUnavailable } from '../assistant-availability';

	let {
		reason,
		failed,
		onretry
	}: { reason: string | undefined; failed: boolean; onretry: () => void } = $props();

	const unavailable = $derived(assistantUnavailable(reason, failed));
	const canConfigure = $derived(reason === 'not_configured' && Boolean($auth.user?.is_admin));
	// Only Organization owners and admins can open Plan & usage.
	const canOpenPlan = $derived(
		unavailable.action === 'plan' &&
			['owner', 'admin'].includes(workspaceCtx.currentWorkspace?.organization_role ?? '')
	);
	// Another app edits through the same access, so it cannot help someone who may not edit.
	const canConnect = $derived(reason !== 'no_edit_access' && !failed);
</script>

<div class="flex flex-1 flex-col justify-center gap-4 p-4" role="status">
	<p class="text-sm">
		{canConfigure ? m.editor_agent_not_configured_admin() : unavailable.message}
	</p>
	<div class="flex flex-col gap-2">
		{#if canConfigure}
			<Button href={resolveAppPath('/settings?tab=configuration')}>
				{m.editor_agent_open_configuration()}
			</Button>
		{:else if canOpenPlan}
			<Button href={resolveAppPath('/settings?tab=plan')}>{m.editor_agent_view_plans()}</Button>
		{:else if unavailable.action === 'retry'}
			<Button onclick={onretry}>{m.common_retry()}</Button>
		{/if}
		{#if canConnect}
			<Button variant="outline" href={resolveAppPath('/settings?tab=developer#mcp-connect')}>
				{m.editor_chat_connect_app()}
			</Button>
		{/if}
	</div>
</div>
