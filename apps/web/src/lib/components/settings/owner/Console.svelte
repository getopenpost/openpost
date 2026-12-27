<script lang="ts" module>
	import type { OwnerTab } from '#lib/settings-navigation.ts';
	export type OwnerView = {
		tab: OwnerTab;
		userId?: string;
		draft?: string;
		filter?: string;
		issueId?: string;
		create?: boolean;
	};
</script>

<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { overviewOptions } from '#lib/query/owner.ts';
	import Inbox from './Inbox.svelte';
	import Customers from './Customers.svelte';
	import Issues from './Issues.svelte';
	import Coupons from './Coupons.svelte';
	import Overview from './Overview.svelte';
	import Activity from './Activity.svelte';

	let { view, onNavigate }: { view: OwnerView; onNavigate: (view: OwnerView) => void } = $props();
	const overview = createQuery(() => ({
		...overviewOptions(),
		enabled: view.tab === 'owner' || view.tab === 'owner-billing'
	}));
	function customer(userId: string) {
		onNavigate({ tab: 'owner-customers', userId });
	}
	function message(userId: string, draft?: string) {
		onNavigate({ tab: 'owner-inbox', userId, draft });
	}
	function feedback(userId: string) {
		onNavigate({ tab: 'owner-feedback', userId });
	}
</script>

<div class="@container min-w-0 space-y-5" data-testid="owner-console">
	{#if view.tab === 'owner-inbox'}
		<Inbox
			needsReply={view.filter === 'needs_reply'}
			startNew={view.create}
			userId={view.userId}
			draft={view.draft}
			onCustomer={customer}
			onFeedback={feedback}
		/>
	{:else if view.tab === 'owner-customers'}
		<Customers
			userId={view.userId}
			filter={view.filter}
			draft={view.draft}
			onMessage={message}
			onFeedback={feedback}
		/>
	{:else if view.tab === 'owner-coupons'}
		<Coupons
			create={view.create}
			onDraft={(draft) => onNavigate({ tab: 'owner-customers', draft })}
		/>
	{:else if view.tab === 'owner-issues' || view.tab === 'owner-feedback'}
		<Issues
			feedback={view.tab === 'owner-feedback'}
			userId={view.userId}
			issueId={view.issueId}
			onCustomer={customer}
		/>
	{:else if view.tab === 'owner-activity'}
		<Activity />
	{:else}
		<div class="flex flex-wrap justify-end gap-2">
			<Button
				size="sm"
				variant="outline"
				onclick={() => onNavigate({ tab: 'owner-coupons', create: true })}
				><ThemeIcon role="tag" />{m.owner_billing_new()}</Button
			>
			<Button
				size="sm"
				variant="focal"
				onclick={() => onNavigate({ tab: 'owner-inbox', create: true })}
				><ThemeIcon role="send" />{m.notifications_event_new_message()}</Button
			>
		</div>
		<Overview
			data={overview.data}
			failed={overview.isError}
			retry={() => void overview.refetch()}
			billing={view.tab === 'owner-billing'}
			onCustomer={customer}
			onMessage={message}
			onFilter={(filter) => onNavigate({ tab: 'owner-customers', filter })}
			onInbox={() => onNavigate({ tab: 'owner-inbox', filter: 'needs_reply' })}
			onIssue={(issueId, report) =>
				onNavigate({ tab: report ? 'owner-feedback' : 'owner-issues', issueId })}
		/>
	{/if}
</div>
