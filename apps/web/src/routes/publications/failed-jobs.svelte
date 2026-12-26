<script lang="ts">
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { failedJobsInfiniteQueryOptions } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { queryAPI } from '#lib/query/api.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';

	/** The raw job records behind failures, for reports. They read after everything else. */
	let { workspaceId }: { workspaceId: string } = $props();

	const PAGE = 50;
	const query = createInfiniteQuery(() =>
		failedJobsInfiniteQueryOptions(queryAPI, workspaceId, { limit: PAGE })
	);
	const jobs = $derived((query.data?.pages ?? []).flatMap((page) => page.items));
	const total = $derived(query.data?.pages[0]?.total ?? 0);

	function postId(job: { publication_id?: string; payload?: string }): string {
		if (job.publication_id || !job.payload) return job.publication_id ?? '';
		try {
			return String(JSON.parse(job.payload).publication_id ?? '');
		} catch {
			return '';
		}
	}
</script>

{#if query.isError}
	<InlineNotice tone="error" class="mt-6" message={m.activity_failed_jobs()} />
{:else if jobs.length}
	<Disclosure
		summary={m.activity_technical_details({ count: total })}
		class="mt-6 border-t pt-4"
		summaryClass="text-xs font-normal text-muted-foreground hover:text-foreground"
	>
		<p class="mt-2 max-w-2xl text-xs leading-5 text-muted-foreground">
			{m.activity_technical_details_description()}
		</p>
		<ul class="mt-3 divide-y">
			{#each jobs as job (job.id)}
				{@const id = postId(job)}
				<li class="flex items-start justify-between gap-4 py-3 text-sm">
					<div class="min-w-0">
						<p class="font-medium">
							{job.type.replaceAll('_', ' ')}{#if job.platform}
								· {getPlatformName(job.platform)}{/if}
						</p>
						<p class="mt-1 text-xs [overflow-wrap:anywhere] text-destructive">
							{job.last_error || m.activity_delivery_failed()}
						</p>
					</div>
					{#if id}
						<Button
							variant="ghost"
							size="sm"
							href={resolveAppPath(`/publications/${encodeURIComponent(id)}`)}
							>{m.common_open_post()}</Button
						>
					{/if}
				</li>
			{/each}
		</ul>
		{#if query.hasNextPage}
			<Button
				variant="outline"
				size="sm"
				class="mt-3"
				disabled={query.isFetching}
				onclick={() => void query.fetchNextPage()}
				>{m.activity_load_more_jobs({ count: Math.min(PAGE, total - jobs.length) })}</Button
			>
		{/if}
	</Disclosure>
{/if}
