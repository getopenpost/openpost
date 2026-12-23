<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { publicationDetailQueryOptions } from '@openpost/query-catalog';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { isAbortError } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { approveRun, type Run } from './api';
	import ApprovalContent from './approval-content.svelte';
	import { stepDisplayName } from './catalog';
	import { locateStep } from './operations';
	import { describeRunError } from './readiness';
	import SectionLoading from '#lib/components/section-loading.svelte';

	let {
		workspaceID,
		run,
		publicationID,
		accounts
	}: {
		workspaceID: string;
		run: Run;
		publicationID: string;
		accounts: SocialAccount[];
	} = $props();
	const post = createQuery(() =>
		publicationDetailQueryOptions(queryAPI, workspaceID, publicationID, 'live')
	);
	const canApprove = $derived(workspaceCtx.currentWorkspace?.can_approve ?? false);
	const next = $derived.by(() => {
		const here = locateStep(run.definition.steps, run.current_step_id ?? '');
		return here?.siblings[here.index + 1];
	});
	let busy = $state(false),
		error = $state('');
	const failure = $derived(error || (post.error ? readQueryErrorMessage(post.error) : ''));

	async function refresh() {
		const [ws, id] = [workspaceID, publicationID];
		busy = true;
		try {
			const result = await post.refetch();
			if (ws !== workspaceID || id !== publicationID) return;
			error = result.error ? readQueryErrorMessage(result.error) || m.workflows_load_failed() : '';
		} finally {
			busy = false;
		}
	}
	async function approve() {
		if (!post.data || busy) return;
		const id = run.id;
		busy = true;
		error = '';
		try {
			// The decision is bound to the version of the post shown here.
			await approveRun(workspaceID, run, post.data.revision);
			showToast(m.workflows_run_approved(), 'success');
		} catch (cause) {
			if (run.id === id && !isAbortError(cause))
				error =
					cause instanceof Error
						? describeRunError(cause.message).message
						: m.workflows_operation_failed();
		} finally {
			busy = false;
		}
	}
</script>

<section class="space-y-4">
	<h3 class="sr-only">{m.workflows_approval()}</h3>
	{#if post.data}<ApprovalContent publication={post.data} {accounts} />
	{:else if !post.error}<SectionLoading rows={1} height="h-24" />{/if}
	{#if failure}<InlineNotice tone="error" message={failure}
			>{#snippet actions()}<Button variant="outline" size="sm" disabled={busy} onclick={refresh}
					>{m.common_refresh()}</Button
				>{/snippet}</InlineNotice
		>{/if}
	{#if post.data}
		<div class="flex flex-wrap items-center gap-2">
			<Button disabled={!canApprove || busy || post.data.status !== 'draft'} onclick={approve}
				>{m.cli_authorize_approve()}</Button
			>
			<Button variant="outline" href={`/publications/${publicationID}`}
				>{m.publication_edit_title()}</Button
			>
			{#if next}<span class="text-sm text-muted-foreground"
					>{m.workflows_approve_next({ step: stepDisplayName(next) })}</span
				>{/if}
		</div>
	{/if}
</section>
