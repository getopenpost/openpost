<script lang="ts">
	import { z } from 'zod';
	import { createQuery } from '@tanstack/svelte-query';
	import { workflowRunQueryOptions } from '@openpost/query-catalog';
	import type { SocialAccount } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { workflowQueryAPI } from '#lib/query/workflows.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import RunApproval from './run-approval.svelte';
	import SectionLoading from '#lib/components/section-loading.svelte';

	let {
		workspaceID,
		run,
		accounts,
		onopen
	}: {
		workspaceID: string;
		run: components['schemas']['WorkflowRunSummary'];
		accounts: SocialAccount[];
		onopen: () => void;
	} = $props();
	// Comment replies are reviewed with their conversation, so only posts are read here.
	const isReply = $derived(run.definition.source.kind === 'comment_received');
	const detail = createQuery(() => ({
		...workflowRunQueryOptions(workflowQueryAPI, workspaceID, run.id),
		enabled: !isReply
	}));
	const publicationID = $derived(
		z
			.string()
			.catch('')
			.parse(
				detail.data?.steps?.find((step) => step.step_id === detail.data?.current_step_id)?.inputs
					?.publication_id
			)
	);
</script>

{#if detail.data && publicationID}
	<RunApproval {workspaceID} run={detail.data} {publicationID} {accounts} />
{:else if detail.error}
	<InlineNotice
		tone="error"
		message={readQueryErrorMessage(detail.error) || m.workflows_load_failed()}
		>{#snippet actions()}<Button variant="outline" size="sm" onclick={() => detail.refetch()}
				>{m.common_retry()}</Button
			>{/snippet}</InlineNotice
	>
{:else if isReply || detail.data}
	<Button variant="outline" size="sm" onclick={onopen}>{m.nav_review()}</Button>
{:else}
	<SectionLoading rows={1} height="h-24" />
{/if}
