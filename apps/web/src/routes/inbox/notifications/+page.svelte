<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { page } from '$app/state';
	import { onMount, tick, untrack } from 'svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { notificationInbox, type Notification } from '#lib/stores/notifications.svelte.ts';
	import type { components } from '#lib/api/types.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { runNotificationAction as runAction } from '#lib/notification-actions.ts';
	import { notificationHref } from '#lib/notification-presentation.ts';
	import { groupNotificationsByDay } from '#lib/notification-groups.ts';
	import NotificationRow from '#lib/components/notification-row.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { Button } from '@openpost/ui/components/button';
	import { relativeClock } from '../inbox-shared.svelte.ts';
	import * as Tabs from '@openpost/ui/components/tabs';

	type NotificationAction = NonNullable<Notification['actions']>[number];
	type ReadFilter = 'all' | 'unread' | 'read';

	let toast = $state('');
	let toastTone = $state<'success' | 'error'>('success');
	let statusMessage = $state('');
	let deleteDialogOpen = $state(false);
	let actionPending = $state('');
	let readPending = $state('');
	let notificationList = $state<HTMLElement | null>(null);
	let bulkActionPending = $state<'mark-read' | 'delete' | ''>('');
	let readFilter = $derived<ReadFilter>(
		page.url.searchParams.get('status') === 'all' ? 'all' : 'unread'
	);

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const workspaceName = $derived(workspaceCtx.currentWorkspace?.name ?? '');
	const clock = relativeClock();
	const inbox = $derived(notificationInbox.snapshot(workspaceId));
	const initialLoading = $derived(Boolean(workspaceId) && !inbox.initialized && !inbox.error);
	const filteredNotifications = $derived.by(() =>
		inbox.items.filter((notification) => {
			if (readFilter === 'unread') return !notification.read_at;
			if (readFilter === 'read') return Boolean(notification.read_at);
			return true;
		})
	);
	const notificationGroups = $derived(
		groupNotificationsByDay(filteredNotifications, new Date(clock.ms))
	);

	onMount(() => {
		void workspaceCtx.initialize();
	});

	$effect(() => {
		const requestedWorkspace = workspaceId;
		if (requestedWorkspace) untrack(() => void notificationInbox.ensureLoaded(requestedWorkspace));
	});

	async function markAllRead() {
		const requestedWorkspace = workspaceId;
		if (!requestedWorkspace || bulkActionPending) return;
		bulkActionPending = 'mark-read';
		const result = await notificationInbox.markRead(requestedWorkspace, { all: true });
		if (workspaceId === requestedWorkspace) {
			if (result.ok) announce(m.notifications_mark_all_success());
			else showToast(m.notifications_mark_all_failed(), 'error');
		}
		bulkActionPending = '';
	}

	async function markNotificationRead(notification: Notification): Promise<boolean> {
		const requestedWorkspace = workspaceId;
		if (!requestedWorkspace || readPending) return false;
		const focused = notificationList?.ownerDocument.activeElement;
		const restoreFocus =
			focused instanceof HTMLElement &&
			focused.closest('[data-notification-id]')?.getAttribute('data-notification-id') ===
				notification.id;
		if (restoreFocus) notificationList?.focus();
		readPending = notification.id;
		const result = await notificationInbox.markRead(requestedWorkspace, {
			ids: [notification.id]
		});
		if (workspaceId === requestedWorkspace) {
			if (result.ok) announce(m.notifications_mark_read_success());
			else showToast(m.notifications_mark_read_failed(), 'error');
		}
		readPending = '';
		await tick();
		if (
			workspaceId === requestedWorkspace &&
			restoreFocus &&
			notificationList &&
			notificationList.ownerDocument.activeElement === notificationList
		) {
			const next = result.ok
				? (notificationList.querySelector<HTMLElement>(
						'[data-notification-id] button:not(:disabled)'
					) ??
					// The read filter is a tab list now; its active tab replaces the
					// pressed-state button this fallback used to target.
					notificationList.querySelector<HTMLElement>(
						'[data-slot="tabs-trigger"][data-state="active"]'
					) ??
					notificationList)
				: focused;
			if (next instanceof HTMLElement && next.isConnected) next.focus();
		}
		return result.ok;
	}

	async function deleteAll(): Promise<DestructiveActionOutcome> {
		const requestedWorkspace = workspaceId;
		if (!requestedWorkspace || bulkActionPending) return { ok: false };
		bulkActionPending = 'delete';
		const result = await notificationInbox.deleteNotifications(requestedWorkspace, { all: true });
		bulkActionPending = '';
		const ok = result.ok && workspaceId === requestedWorkspace;
		return {
			ok,
			message: ok ? undefined : m.notifications_delete_all_failed(),
			successMessage: ok ? m.notifications_delete_all_success() : undefined
		};
	}

	async function openNotification(notification: Notification) {
		const requestedWorkspace = workspaceId;
		if (!notification.read_at && !(await markNotificationRead(notification))) return;
		if (workspaceId !== requestedWorkspace) return;
		const href = notificationHref(notification);
		if (href) await goto(resolveAppPath(href));
	}

	async function loadMore() {
		const requestedWorkspace = workspaceId;
		if (!requestedWorkspace) return;
		const previousCount = notificationInbox.snapshot(requestedWorkspace).items.length;
		const result = await notificationInbox.loadMore(requestedWorkspace);
		if (workspaceId !== requestedWorkspace || !result.ok) return;
		const loadedCount = notificationInbox.snapshot(requestedWorkspace).items.length - previousCount;
		if (loadedCount > 0) announce(m.notifications_more_loaded({ count: loadedCount }));
	}

	async function runNotificationAction(notification: Notification, action: NotificationAction) {
		const requestedWorkspace = workspaceId;
		const actionKey = `${notification.id}:${action.label}`;
		actionPending = actionKey;
		try {
			const result = await runAction(requestedWorkspace, notification, action);
			if (workspaceId !== requestedWorkspace) return;
			if (result.kind === 'failed') showToast(result.message, 'error');
			else if (result.kind === 'retried') {
				showToast(result.message, 'success');
				if (!notification.read_at) await markNotificationRead(notification);
			} else if (result.kind === 'open')
				await openNotification({ ...notification, href: result.href });
		} finally {
			if (actionPending === actionKey) actionPending = '';
		}
	}

	function showToast(message: string, tone: 'success' | 'error') {
		toast = message;
		toastTone = tone;
	}

	function announce(message: string) {
		toast = '';
		statusMessage = message;
	}
</script>

<svelte:head>
	<title>{m.common_notifications()} · {appBranding.profile.display_name}</title>
</svelte:head>

{#if toast}
	<AppToast message={toast} tone={toastTone} onDismiss={() => (toast = '')} />
{/if}

<p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{statusMessage}</p>

<PageContainer
	title={m.common_notifications()}
	themeIconRole="notification"
	headerActionLayout="inline"
	loading={initialLoading}
	loadingLayout="list"
	loadingItems={6}
>
	{#snippet actions()}
		<div class="flex items-center gap-2">
			<Button
				variant="outline"
				onclick={() => void markAllRead()}
				disabled={inbox.unreadCount === 0 || bulkActionPending !== ''}
			>
				<ThemeIcon role="check" class="size-4" /><span class="hidden sm:inline"
					>{m.common_mark_all_read()}</span
				><span class="sr-only sm:hidden">{m.common_mark_all_read()}</span>
			</Button>
			<Button
				variant="outline"
				size="icon"
				aria-label={m.notifications_open_settings()}
				onclick={() => void goto(resolve('/settings?tab=notifications' as '/'))}
			>
				<ThemeIcon role="settings" class="size-4" />
			</Button>
		</div>
	{/snippet}

	{#if inbox.error && inbox.items.length > 0}
		<AppToast
			message={inbox.error}
			tone="error"
			actionLabel={m.common_retry()}
			onAction={() => void notificationInbox.refresh(workspaceId)}
		/>
	{:else if inbox.error}
		<InlineNotice tone="error" message={inbox.error} class="mb-5">
			{#snippet actions()}
				<Button
					variant="outline"
					size="sm"
					disabled={inbox.loading}
					onclick={() => void notificationInbox.refresh(workspaceId)}
				>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if inbox.initialized && inbox.items.length === 0}
		<EmptyState
			themeIconRole="notification"
			title={readFilter === 'unread'
				? m.common_you_re_all_caught_up()
				: m.notifications_no_results_title()}
			variant="muted"
		/>
	{:else if inbox.items.length > 0}
		<section bind:this={notificationList} tabindex="-1" aria-label={m.common_notifications()}>
			<div class="mb-5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
				<Tabs.Root value={readFilter} onValueChange={(next) => (readFilter = next as ReadFilter)}>
					<Tabs.List aria-label={m.notifications_filter_label()}>
						<Tabs.Trigger value="unread">
							{m.notifications_filter_unread()}
							{#if inbox.unreadCount > 0}<span
									class="ms-1.5 min-w-5 rounded-full bg-muted px-1.5 text-xs text-foreground tabular-nums"
									>{inbox.unreadCount}</span
								>{/if}
						</Tabs.Trigger>
						<Tabs.Trigger value="read">{m.notifications_filter_read()}</Tabs.Trigger>
						<Tabs.Trigger value="all">{m.common_all()}</Tabs.Trigger>
					</Tabs.List>
				</Tabs.Root>
				<Button
					variant="ghost"
					size="sm"
					class="text-muted-foreground hover:text-destructive"
					disabled={bulkActionPending !== ''}
					onclick={() => (deleteDialogOpen = true)}
				>
					<ThemeIcon role="delete" class="size-4" /><span class="max-sm:sr-only"
						>{m.notifications_delete_all()}</span
					>
				</Button>
			</div>

			{#if filteredNotifications.length === 0}
				<EmptyState
					themeIconRole="notification"
					title={m.notifications_no_results_title()}
					actionLabel={m.notifications_reset_filter()}
					onAction={() => (readFilter = 'all')}
					variant="muted"
					headingLevel={2}
				/>
			{:else}
				<div class="space-y-6">
					{#each notificationGroups as group (group.key)}
						<section aria-labelledby={`notification-group-${group.key}`}>
							<h2
								id={`notification-group-${group.key}`}
								class="border-b px-3 pb-2 text-sm font-semibold text-foreground"
							>
								{group.label}
							</h2>
							<div class="divide-y">
								{#each group.items as notification (notification.id)}
									<NotificationRow
										{notification}
										disabled={readPending !== '' || actionPending !== ''}
										now={clock.ms}
										onOpen={(item) => void openNotification(item)}
										onAction={(item, action) => void runNotificationAction(item, action)}
										onMarkRead={(item) => void markNotificationRead(item)}
									/>
								{/each}
							</div>
						</section>
					{/each}
				</div>
			{/if}

			{#if inbox.loadMoreError}
				<InlineNotice
					tone="error"
					message={inbox.loadMoreError || m.notifications_load_more_failed()}
					class="mt-5"
				>
					{#snippet actions()}
						<Button
							variant="outline"
							size="sm"
							disabled={inbox.loadingMore}
							onclick={() => void loadMore()}
						>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}
			{#if inbox.nextCursor}
				<div class="mt-5 flex justify-center">
					<Button variant="outline" disabled={inbox.loadingMore} onclick={() => void loadMore()}>
						{inbox.loadingMore ? m.notifications_loading_more() : m.common_load_more()}
					</Button>
				</div>
			{/if}
		</section>
	{/if}
</PageContainer>

<DestructiveConfirmDialog
	bind:open={deleteDialogOpen}
	title={m.notifications_delete_all_confirm_title()}
	description={m.notifications_delete_all_confirm_description({ workspace: workspaceName })}
	confirmLabel={m.notifications_delete_all()}
	onConfirm={deleteAll}
/>
