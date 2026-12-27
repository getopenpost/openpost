<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import { NativeSelect } from '@openpost/ui/components/native-select';
	import { m } from '#lib/paraglide/messages.js';
	import { client } from '#lib/api/client.ts';
	import { overviewOptions } from '#lib/query/owner.ts';
	import { resolve } from '$app/paths';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import Inbox from './Inbox.svelte';
	import Customers from './Customers.svelte';
	import Issues from './Issues.svelte';
	import Coupons from './Coupons.svelte';
	import Overview from './Overview.svelte';
	import Suggestion from './Suggestion.svelte';
	import Activity from './Activity.svelte';

	const tabs = $derived([
		['today', m.common_today()],
		['customers', m.owner_customers()],
		['inbox', m.common_inbox()],
		['feedback', m.review_feedback()],
		['issues', m.owner_issues()],
		['billing', m.settings_billing()],
		['coupons', m.owner_coupons()],
		['activity', m.owner_changes()]
	] as const);
	type Section = (typeof tabs)[number][0];
	type View = {
		tab: Section;
		userId?: string;
		draft?: string;
		filter?: string;
		issueId?: string;
		create?: boolean;
	};
	let { initialUser }: { initialUser?: string } = $props();
	let view = $state.raw<View>(
		untrack(() => (initialUser ? { tab: 'customers', userId: initialUser } : { tab: 'today' }))
	);
	let section = $state<HTMLElement>();
	let importing = $state(false);
	let imported = $state<number>();
	let more = $state(false);
	let syncFailed = $state(false);
	let page = 1;
	const cache = useQueryClient();
	const overview = createQuery(() => ({
		...overviewOptions(),
		enabled: ['today', 'billing', 'issues', 'feedback'].includes(view.tab)
	}));
	function navigate(tab: Section, options: Omit<View, 'tab'> = {}) {
		view = { tab, ...options };
		void tick().then(() => {
			section?.focus({ preventScroll: true });
			if (section && section.getBoundingClientRect().top < 0)
				section.scrollIntoView({ block: 'start' });
		});
	}
	function customer(userId: string) {
		navigate('customers', { userId });
	}
	function message(userId: string, draft?: string) {
		navigate('inbox', { userId, draft });
	}
	function feedback(userId: string) {
		navigate('feedback', { userId });
	}

	async function refreshGithub(next = false) {
		if (importing) return;
		importing = true;
		syncFailed = false;
		const requested = next ? page + 1 : 1;
		try {
			const { data } = await client.POST('/admin/owner/github', { body: { page: requested } });
			if (!data) {
				syncFailed = true;
				return;
			}
			page = requested;
			imported = (next ? (imported ?? 0) : 0) + data.imported;
			more = data.more;
			await cache.invalidateQueries({ queryKey: ['owner', 'issues'] });
		} catch {
			syncFailed = true;
		} finally {
			importing = false;
		}
	}
</script>

<div class="owner-console @container min-w-0 space-y-5" data-testid="owner-console">
	<nav class="hidden flex-wrap gap-1 border-b pb-3 sm:flex" aria-label={m.owner_console()}>
		{#each tabs as [id, label] (id)}
			<Button
				size="sm"
				variant={view.tab === id ? 'secondary' : 'ghost'}
				aria-current={view.tab === id ? 'page' : undefined}
				onclick={() => navigate(id)}>{label}</Button
			>
		{/each}
	</nav>
	<div class="sm:hidden">
		<NativeSelect
			aria-label={m.owner_console()}
			value={view.tab}
			onchange={(event) => {
				const target = tabs.find(([id]) => id === event.currentTarget.value);
				if (target) navigate(target[0]);
			}}
		>
			{#each tabs as [id, label] (id)}<option value={id}>{label}</option>{/each}
		</NativeSelect>
	</div>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<h2
			tabindex="-1"
			bind:this={section}
			class="scroll-mt-24 text-lg font-semibold tracking-tight outline-none"
		>
			{tabs.find(([id]) => view.tab === id)?.[1]}
		</h2>
		{#if view.tab === 'today' || view.tab === 'billing'}
			<div class="flex flex-wrap gap-2">
				<Button size="sm" variant="outline" onclick={() => navigate('coupons', { create: true })}
					><ThemeIcon role="billing" />{m.owner_billing_new()}</Button
				>
				<Button size="sm" variant="focal" onclick={() => navigate('inbox', { create: true })}
					><ThemeIcon role="send" />{m.notifications_event_new_message()}</Button
				>
			</div>
		{:else if view.tab === 'issues'}
			<div class="flex flex-wrap gap-2">
				<Button size="sm" variant="outline" disabled={importing} onclick={() => refreshGithub()}
					>{m.owner_github()}</Button
				>
				{#if more}<Button
						size="sm"
						variant="ghost"
						disabled={importing}
						onclick={() => refreshGithub(true)}>{m.owner_more_github()}</Button
					>{/if}
			</div>
		{/if}
	</div>
	{#key view}
		{#if view.tab === 'inbox'}
			<Inbox
				needsReply={view.filter === 'needs_reply'}
				startNew={view.create}
				userId={view.userId}
				draft={view.draft}
				onCustomer={customer}
				onFeedback={feedback}
			/>
		{:else if view.tab === 'customers'}
			<Customers
				userId={view.userId}
				filter={view.filter}
				draft={view.draft}
				onMessage={message}
				onFeedback={feedback}
			/>
		{:else if view.tab === 'coupons'}
			<Coupons create={view.create} onDraft={(draft) => navigate('customers', { draft })} />
		{:else if view.tab === 'issues' || view.tab === 'feedback'}
			{#if view.tab === 'issues'}
				{#if syncFailed}<InlineNotice tone="error" message={m.owner_sync_error()} />
				{:else if imported !== undefined}<p class="text-sm text-muted-foreground" role="status">
						{m.owner_refreshed({ count: imported })}
					</p>{/if}
			{/if}
			<Issues
				feedback={view.tab === 'feedback'}
				userId={view.userId}
				issueId={view.issueId}
				onCustomer={customer}
			>
				{#snippet tools(id: string)}{#key id}<Suggestion
							{id}
							enabled={overview.data?.ai ?? false}
						/>{/key}{/snippet}
			</Issues>
		{:else if view.tab === 'activity'}
			<Activity />
		{:else}
			<Overview
				data={overview.data}
				failed={overview.isError}
				retry={() => void overview.refetch()}
				billing={view.tab === 'billing'}
				onCustomer={customer}
				onMessage={message}
				onFilter={(filter) => navigate('customers', { filter })}
				onInbox={() => navigate('inbox', { filter: 'needs_reply' })}
				onIssue={(issueId, report) => navigate(report ? 'feedback' : 'issues', { issueId })}
			/>
			{#if view.tab === 'today'}
				<div class="space-y-2 border-t pt-4">
					<h3 class="text-sm font-medium">{m.owner_operations()}</h3>
					<div class="flex flex-wrap gap-x-4 gap-y-2 text-sm">
						{#each [['instance', m.settings_instance_status_tab()], ['configuration', m.settings_configuration()], ['ai-prompts', m.settings_ai_prompts()], ['users', m.settings_instance_users()], ['instance-audit', m.settings_instance_audit_title()]] as [id, label] (id)}
							<a class="underline underline-offset-4" href={resolve('/settings') + '?tab=' + id}
								>{label}</a
							>
						{/each}
					</div>
				</div>
			{/if}
		{/if}
	{/key}
</div>

<style>
	/* The forms plugin positions the native select arrow at the physical right. */
	.owner-console :global(select:dir(rtl)) {
		background-position: 0.65rem center;
	}
</style>
