<script lang="ts">
	import { tick } from 'svelte';
	import PageTabs from '#lib/components/page-tabs.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { createQuery } from '@tanstack/svelte-query';
	import { workspaceAccountsQueryOptions } from '@openpost/query-catalog';
	import { queryAPI } from '#lib/query/api.ts';
	import { inboxUnreadQueryOptions } from '#lib/query/inbox.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { remembersPeople } from './people/person-text.ts';

	type InboxTab = 'all' | 'comments' | 'mentions' | 'messages' | 'reviews' | 'regulars';

	interface Props {
		active: InboxTab;
	}

	let { active }: Props = $props();

	const summary = createQuery(() =>
		inboxUnreadQueryOptions(workspaceCtx.currentWorkspace?.id ?? '')
	);
	const accounts = createQuery(() =>
		workspaceAccountsQueryOptions(queryAPI, workspaceCtx.currentWorkspace?.id ?? '')
	);
	const hasRegulars = $derived(
		active === 'regulars' || accounts.data?.some(({ platform }) => remembersPeople(platform))
	);
	// The summary counts unread engagement across kinds, so it badges Public, not Comments.
	function count(tab: InboxTab) {
		if (tab === 'all') return summary.data?.unread_comments ?? 0;
		if (tab === 'messages') return summary.data?.unread_conversations ?? 0;
		return 0;
	}

	// The badges arrive after the tabs and push the last ones out of a narrow screen.
	$effect(() => {
		if (!summary.data) return;
		void tick().then(() =>
			document
				.querySelector('[data-testid="communications-navigation"] [aria-current="page"]')
				?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
		);
	});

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
		},
		{ id: 'regulars', href: '/inbox/regulars', label: m.people_regulars }
	];
</script>

<PageTabs
	{active}
	label={m.common_inbox()}
	testId="communications-navigation"
	tabs={tabs
		.filter(({ id }) => id !== 'regulars' || hasRegulars)
		.map((tab) => ({
			id: tab.id,
			href: tab.href,
			label: tab.label(),
			count: count(tab.id)
		}))}
/>
