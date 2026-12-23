<script lang="ts">
	import PageTabs from '#lib/components/page-tabs.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { createQuery } from '@tanstack/svelte-query';
	import { inboxUnreadQueryOptions } from '#lib/query/inbox.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

	type InboxTab = 'all' | 'comments' | 'mentions' | 'messages' | 'reviews';

	interface Props {
		active: InboxTab;
	}

	let { active }: Props = $props();

	const summary = createQuery(() =>
		inboxUnreadQueryOptions(workspaceCtx.currentWorkspace?.id ?? '')
	);
	// The summary counts unread engagement across kinds, so it badges Public, not Comments.
	function count(tab: InboxTab) {
		if (tab === 'all') return summary.data?.unread_comments ?? 0;
		if (tab === 'messages') return summary.data?.unread_conversations ?? 0;
		return 0;
	}

	const tabs: { id: InboxTab; href: string; label: () => string }[] = [
		{ id: 'all', href: '/inbox/engagement', label: m.preview_public },
		{
			id: 'comments',
			href: '/inbox/engagement?kind=comment',
			label: m.common_comments
		},
		{ id: 'mentions', href: '/inbox/engagement?kind=mention', label: m.common_mentions },
		{ id: 'messages', href: '/inbox/messages', label: m.common_messages },
		{
			id: 'reviews',
			href: '/inbox/engagement?kind=review',
			label: m.engagement_activity_reviews
		}
	];
</script>

<PageTabs
	{active}
	label={m.common_inbox()}
	testId="communications-navigation"
	tabs={tabs.map((tab) => ({
		id: tab.id,
		href: tab.href,
		label: tab.label(),
		count: count(tab.id)
	}))}
/>
