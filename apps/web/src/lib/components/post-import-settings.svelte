<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import {
		postImportPageQueryOptions,
		postImportQueryKey,
		postImportQueryOptions
	} from '@openpost/query-catalog';
	import { client } from '#lib/api/client.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { postImportQueryAPI } from '#lib/query/post-imports.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatDate } from '#lib/relative-time.ts';
	import SectionLoading from '#lib/components/section-loading.svelte';

	let {
		workspaceID,
		accountID,
		canEdit = false
	}: { workspaceID: string; accountID: string; canEdit?: boolean } = $props();
	const imports = createQuery(() => ({
		...postImportQueryOptions(postImportQueryAPI, workspaceID, accountID),
		refetchInterval: 60_000
	}));
	let saving = $state(false);
	let saveError = $state('');
	let extraPosts = $state<
		Array<{ id: string; title: string; text: string; external_url: string; published_at: string }>
	>([]);
	let nextCursor = $state<string | null>(null);
	let loadingMore = $state(false);
	let loadMoreError = $state('');
	let accountKey = '';
	let firstPageData: typeof imports.data;
	let paginationGeneration = 0;
	$effect(() => {
		const key = `${workspaceID}:${accountID}`;
		const data = imports.data;
		if (accountKey === key && firstPageData === data) return;
		accountKey = key;
		firstPageData = data;
		paginationGeneration += 1;
		queryClient.removeQueries({
			queryKey: [...postImportQueryKey(workspaceID, accountID), 'page']
		});
		extraPosts = [];
		nextCursor = null;
		loadingMore = false;
		loadMoreError = '';
	});
	let posts = $derived.by(() => {
		const seen = new Set<string>();
		return [...(imports.data?.posts ?? []), ...extraPosts].filter((post) => {
			if (seen.has(post.id)) return false;
			seen.add(post.id);
			return true;
		});
	});

	async function loadMore() {
		const cursor = nextCursor ?? imports.data?.next_cursor;
		if (!cursor || loadingMore) return;
		const requestWorkspaceID = workspaceID;
		const requestAccountID = accountID;
		const requestGeneration = paginationGeneration;
		const isCurrentRequest = () =>
			workspaceID === requestWorkspaceID &&
			accountID === requestAccountID &&
			paginationGeneration === requestGeneration;
		loadingMore = true;
		loadMoreError = '';
		try {
			const data = await queryClient.fetchQuery(
				postImportPageQueryOptions(postImportQueryAPI, requestWorkspaceID, requestAccountID, cursor)
			);
			if (isCurrentRequest()) {
				extraPosts = [...extraPosts, ...(data.posts ?? [])];
				nextCursor = data.next_cursor ?? '';
			}
		} catch {
			if (isCurrentRequest()) {
				loadMoreError = m.account_imports_load_failed();
			}
		} finally {
			if (isCurrentRequest()) loadingMore = false;
		}
	}

	async function setEnabled(enabled: boolean) {
		if (saving || !canEdit) return;
		saving = true;
		saveError = '';
		const requestWorkspaceID = workspaceID;
		const requestAccountID = accountID;
		try {
			const { data, error } = await client.PUT('/accounts/{account_id}/post-imports', {
				params: { path: { account_id: requestAccountID } },
				body: { workspace_id: requestWorkspaceID, enabled }
			});
			if (error || !data) throw new Error(error?.detail || m.account_imports_save_failed());
			queryClient.setQueryData(postImportQueryKey(requestWorkspaceID, requestAccountID), data);
		} catch (cause) {
			if (workspaceID === requestWorkspaceID && accountID === requestAccountID) {
				saveError = readQueryErrorMessage(cause) ?? m.account_imports_save_failed();
			}
		} finally {
			saving = false;
		}
	}
</script>

{#snippet postList(items: typeof posts, cursor: string | undefined)}
	{#if items.length > 0}
		<ul class="divide-y rounded-lg border bg-card">
			{#each items as post (post.id)}
				<li class="space-y-1 px-3 py-2">
					{#if post.external_url}
						<a
							class="focus-ring line-clamp-2 text-sm font-medium underline-offset-2 hover:underline"
							href={post.external_url}
							target="_blank"
							rel="noopener noreferrer"
						>
							{post.title || post.text}
						</a>
					{:else}
						<p class="line-clamp-2 text-sm font-medium">{post.title || post.text}</p>
					{/if}
					<p class="text-xs text-muted-foreground">
						{formatDate(post.published_at)}
					</p>
				</li>
			{/each}
		</ul>
		{#if cursor}
			<Button
				type="button"
				variant="outline"
				size="sm"
				class="min-h-9 [@media(pointer:coarse)]:min-h-11"
				disabled={loadingMore}
				onclick={() => void loadMore()}
			>
				{m.common_load_more()}
			</Button>
		{/if}
		{#if loadMoreError}<InlineNotice tone="error" message={loadMoreError} />{/if}
	{/if}
{/snippet}

{#snippet settingsContent(data: NonNullable<typeof imports.data>)}
	{#if saveError}
		<InlineNotice tone="error" message={saveError} />
	{/if}
	<div class="space-y-3 rounded-lg border bg-card p-3">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<p class="text-sm font-medium">{m.account_imports_toggle()}</p>
			<Button
				type="button"
				variant={data.enabled ? 'outline' : 'default'}
				size="sm"
				class="min-h-9 [@media(pointer:coarse)]:min-h-11"
				disabled={saving || !canEdit || (!data.enabled && !data.supported)}
				onclick={() => void setEnabled(!data.enabled)}
			>
				{data.enabled ? m.account_imports_turn_off() : m.account_imports_turn_on()}
			</Button>
		</div>
		{#if !data.supported}
			<p class="text-xs text-muted-foreground">{data.unavailable_reason}</p>
		{:else if data.enabled && !data.failure_message && !posts.length}
			<p class="text-xs text-muted-foreground">
				{data.last_success_at ? m.account_imports_empty() : m.account_imports_waiting()}
			</p>
		{/if}
		{#if data.failure_message}
			<p class="text-xs text-destructive" role="status">{data.failure_message}</p>
		{/if}
	</div>
	{@render postList(posts, nextCursor ?? data.next_cursor)}
{/snippet}

<section class="space-y-3" aria-labelledby="account-imports-heading">
	<div class="space-y-1">
		<h3 id="account-imports-heading" class="text-sm font-semibold">
			{m.account_imports_heading()}
		</h3>
	</div>
	{#if imports.isPending}
		<SectionLoading rows={1} height="h-16" />
	{:else if imports.error}
		<InlineNotice
			tone="error"
			message={readQueryErrorMessage(imports.error) ?? m.account_imports_load_failed()}
		>
			{#snippet actions()}
				<Button type="button" variant="outline" size="sm" onclick={() => void imports.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else if imports.data}
		{@render settingsContent(imports.data)}
	{/if}
</section>
