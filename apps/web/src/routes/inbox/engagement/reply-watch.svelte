<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { jobStatusQueryOptions } from '@openpost/query-catalog';
	import { inboxQueryAPI } from '#lib/query/inbox.ts';

	let {
		workspaceId,
		jobId,
		onsettled
	}: { workspaceId: string; jobId: string; onsettled: (sent: boolean) => void } = $props();

	const job = createQuery(() => ({
		...jobStatusQueryOptions(inboxQueryAPI, workspaceId, jobId),
		refetchInterval: (query) =>
			['completed', 'failed'].includes(query.state.data?.status ?? '') ? false : 4000
	}));
	let settled = false;
	$effect(() => {
		const status = job.data?.status;
		if (settled || (status !== 'completed' && status !== 'failed')) return;
		settled = true;
		onsettled(status === 'completed');
	});
</script>
