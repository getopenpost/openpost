<!-- What people said under this post. Answering happens in Inbox. -->
<script lang="ts">
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { engagementQueryOptions } from '@openpost/query-catalog';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { resolveAppPath } from '#lib/app-path.ts';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { authorName } from '#lib/person-name.ts';
	import { inboxQueryAPI } from '#lib/query/inbox.ts';

	let { workspaceId, publicationId }: { workspaceId: string; publicationId: string } = $props();

	const query = createInfiniteQuery(() =>
		engagementQueryOptions(inboxQueryAPI, workspaceId, {
			kind: 'comment',
			publicationId,
			limit: 100
		})
	);
	const comments = $derived(
		(query.data?.pages ?? []).flatMap((page) => page.items ?? []).filter((item) => !item.is_ours)
	);
	const count = $derived(`${comments.length}${query.hasNextPage ? '+' : ''}`);
	const href = $derived(
		resolveAppPath(`/inbox/engagement?kind=comment&post=${encodeURIComponent(publicationId)}`)
	);
</script>

{#if comments.length}
	<section>
		<SectionHeading class="mb-2">
			{m.common_comments()}
			<span class="ms-1 font-normal text-muted-foreground tabular-nums">{count}</span>
		</SectionHeading>
		<a
			{href}
			aria-label={m.inbox_post_comments()}
			class="group flex items-center gap-3 border-y py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
		>
			<span class="min-w-0 flex-1 space-y-2 text-sm">
				{#each comments.slice(0, 2) as comment (comment.id)}
					<span class="line-clamp-2 [overflow-wrap:anywhere]">
						<bdi class="font-medium">{authorName(comment)}</bdi>
						<bdi class="text-muted-foreground">{comment.body}</bdi>
					</span>
				{/each}
			</span>
			<ThemeIcon
				role="chevron-right"
				class="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
			/>
		</a>
	</section>
{/if}
