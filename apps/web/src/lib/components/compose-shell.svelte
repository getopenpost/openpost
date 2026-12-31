<script lang="ts" module>
	export { loadComposerStart } from '#lib/composer/start-data.ts';
</script>

<script lang="ts">
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import ComposeTextPost from './compose-text-post.svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import type { PreparedToolDraft } from '#lib/composer/tool-draft-storage.ts';
	import InlineNotice from './inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';

	let { hideSetupGuideOnDesktop = false }: { hideSetupGuideOnDesktop?: boolean } = $props();

	const initialScheduleDate = $derived(page.url.searchParams.get('date'));
	const initialScheduleTime = $derived(page.url.searchParams.get('time'));
	const initialWorkspaceId = $derived(page.url.searchParams.get('workspace_id'));
	const initialAccountIds = $derived(
		(page.url.searchParams.get('account_ids') ?? '').split(',').filter(Boolean)
	);
	const initialMediaIds = $derived(page.url.searchParams.getAll('media_id'));
	let featureSetupDone = $state(false);
	const asksWhatToSync = $derived(
		!featureSetupDone &&
			initialAccountIds.length > 0 &&
			Boolean(workspaceCtx.workspaces.find(({ id }) => id === initialWorkspaceId)?.can_edit)
	);
	const featureSetupPart = new OnDemand(
		() => import('./account-feature-setup-dialog.svelte'),
		() => asksWhatToSync,
		() => (featureSetupDone = true)
	);
	const composerResetCounter = $derived(ui.composerResetCounter);
	const toolDraftToken = $derived(page.url.searchParams.get('tool_draft') ?? '');
	const toolDraftActor = $derived($auth.user?.id ?? '');
	const toolDraftWorkspace = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	let toolDraftConsumed = $state(false);
	let toolDraft = $state.raw<PreparedToolDraft | null>(null);
	let toolDraftLoading = $state(false);
	let toolDraftError = $state('');
	let toolDraftAttempt = $state(0);
	let loadedToolDraftToken = '';
	const toolDrafts = () => import('#lib/composer/tool-draft-storage.ts');
	const initialComposerResetCounter = ui.composerResetCounter;

	$effect(() => {
		const token = toolDraftToken;
		const actor = toolDraftActor;
		const workspace = toolDraftWorkspace;
		void toolDraftAttempt;
		if (token && composerResetCounter !== initialComposerResetCounter) {
			handleComposerReset();
			return;
		}
		if (toolDraftConsumed) return;
		if (!token || !actor || !workspace || loadedToolDraftToken === token) return;
		const controller = new AbortController();
		toolDraftLoading = true;
		toolDraftError = '';
		void toolDrafts()
			.then(({ prepareToolDraft }) => prepareToolDraft(token, actor, workspace, controller.signal))
			.then((draft) => {
				if (controller.signal.aborted) return;
				toolDraft = draft;
				if (draft) {
					loadedToolDraftToken = token;
				} else toolDraftError = m.tool_draft_missing();
			})
			.catch((cause) => {
				if (controller.signal.aborted) return;
				toolDraftError =
					cause instanceof Error && cause.message === 'tool_draft_workspace_changed'
						? m.tool_draft_workspace_changed()
						: m.tool_draft_prepare_failed();
			})
			.finally(() => {
				if (!controller.signal.aborted) toolDraftLoading = false;
			});
		return () => controller.abort();
	});

	// A saved draft moves the address to its own page without leaving this one, so a fresh post
	// has to move it back.
	let addressedReset = initialComposerResetCounter;
	$effect(() => {
		if (composerResetCounter === addressedReset) return;
		addressedReset = composerResetCounter;
		if (untrack(() => page.shallow && page.url.pathname === resolve('/')))
			void goto(resolve('/'), { shallow: true, replace: true, state: page.state });
	});

	function forgetToolDraft(token: string) {
		void toolDrafts().then(({ removeToolDraft }) => removeToolDraft(token));
	}

	function handleComposerReset() {
		toolDraftConsumed = true;
		toolDraft = null;
		goto(resolve('/'), { shallow: true, replace: true, state: page.state });
	}

	function handlePublicationDraftCreated(id: string) {
		toolDraftConsumed = true;
		if (loadedToolDraftToken) forgetToolDraft(loadedToolDraftToken);
		toolDraft = null;
		goto(resolveAppPath(`/publications/${encodeURIComponent(id)}`), {
			shallow: true,
			replace: true,
			state: page.state
		});
	}
</script>

<div class="flex min-h-0 flex-1 flex-col bg-background" data-testid="compose-shell">
	{#if toolDraftToken && !toolDraftConsumed && (toolDraftLoading || toolDraftError || !toolDraft)}
		<div class="mx-auto w-full max-w-lg p-5">
			{#if toolDraftError}
				<InlineNotice tone="error" message={toolDraftError}>
					{#snippet actions()}<Button variant="outline" onclick={() => toolDraftAttempt++}
							>{m.common_retry()}</Button
						>{/snippet}
				</InlineNotice>
			{:else}<p role="status">{m.tool_draft_preparing()}</p>{/if}
		</div>
	{:else}
		{#key composerResetCounter}
			<div data-testid="text-thread-composer-shell" class="flex min-h-0 flex-1 flex-col">
				<ComposeTextPost
					initialToolDraft={composerResetCounter === initialComposerResetCounter ? toolDraft : null}
					{initialScheduleDate}
					{initialScheduleTime}
					{initialWorkspaceId}
					{initialAccountIds}
					{initialMediaIds}
					{hideSetupGuideOnDesktop}
					onSuccess={handleComposerReset}
					onDeleted={handleComposerReset}
					onDraftCreated={handlePublicationDraftCreated}
				/>
			</div>
		{/key}
	{/if}
	{#if asksWhatToSync && initialWorkspaceId && featureSetupPart.component}
		<featureSetupPart.component
			workspaceId={initialWorkspaceId}
			accountIds={initialAccountIds}
			onDone={() => (featureSetupDone = true)}
		/>
	{/if}
</div>
