<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { page } from '$app/state';
	import { onMount, tick, untrack } from 'svelte';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { notificationInbox, type Notification } from '#lib/stores/notifications.svelte.ts';
	import type { components } from '#lib/api/types.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import {
		isKnownNotificationTopic,
		notificationTopicIcon,
		notificationTopicLabel,
		notificationTopicTone
	} from '#lib/notification-topics.ts';
	import { runNotificationAction as runAction } from '#lib/notification-actions.ts';
	import { formatActivityTime, formatFullTimestamp } from '#lib/relative-time.ts';
	import {
		presentNotification,
		isSafeLocalNotificationHref
	} from '#lib/notification-presentation.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Tabs from '#lib/components/ui/tabs/index.ts';

	type NotificationAction = NonNullable<Notification['actions']>[number];
	type ReadFilter = 'all' | 'unread' | 'read';

	interface NotificationGroup {
		key: string;
		label: string;
		items: Notification[];
	}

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
	let nowMs = $state(Date.now());
	const inbox = $derived(notificationInbox.snapshot(workspaceId));
	const initialLoading = $derived(Boolean(workspaceId) && !inbox.initialized && !inbox.error);
	const filteredNotifications = $derived.by(() =>
		inbox.items.filter((notification) => {
			if (readFilter === 'unread') return !notification.read_at;
			if (readFilter === 'read') return Boolean(notification.read_at);
			return true;
		})
	);
	const notificationGroups = $derived(groupNotifications(filteredNotifications));

	onMount(() => {
		void workspaceCtx.initialize();
		const interval = window.setInterval(() => (nowMs = Date.now()), 30_000);
		return () => window.clearInterval(interval);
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
		if (isSafeLocalNotificationHref(notification.href)) {
			await goto(resolveAppPath(notification.href));
		}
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

	function groupNotifications(notifications: Notification[]): NotificationGroup[] {
		const groups: NotificationGroup[] = [];
		for (const notification of notifications) {
			const date = new Date(notification.created_at);
			const key = dateGroupKey(date);
			const existing = groups.find((group) => group.key === key);
			if (existing) existing.items.push(notification);
			else groups.push({ key, label: dateGroupLabel(date), items: [notification] });
		}
		return groups;
	}

	function dateGroupKey(date: Date): string {
		if (Number.isNaN(date.getTime())) return 'unknown';
		const difference = calendarDayDifference(date);
		if (difference === 0) return 'today';
		if (difference === 1) return 'yesterday';
		return `date-${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
	}

	function dateGroupLabel(date: Date): string {
		if (Number.isNaN(date.getTime())) return m.notifications_heading();
		const difference = calendarDayDifference(date);
		if (difference === 0) return m.notifications_group_today();
		if (difference === 1) return m.notifications_group_yesterday();
		return new Intl.DateTimeFormat(getLocaleTag(), { dateStyle: 'full' }).format(date);
	}

	function calendarDayDifference(date: Date): number {
		const now = new Date();
		const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
		const target = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
		return Math.round((today - target) / 86_400_000);
	}
</script>

<svelte:head>
	<title>{m.notifications_heading()} · {appBranding.profile.display_name}</title>
</svelte:head>

{#if toast}
	<AppToast
		message={toast}
		tone={toastTone}
		dismissLabel={m.common_dismiss()}
		onDismiss={() => (toast = '')}
	/>
{/if}

<p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{statusMessage}</p>

<PageContainer
	title={m.notifications_heading()}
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
					>{m.notifications_mark_all_read()}</span
				><span class="sr-only sm:hidden">{m.notifications_mark_all_read()}</span>
			</Button>
			<Tip label={m.notifications_open_settings()}>
				{#snippet trigger(tipProps)}
					<Button
						{...tipProps}
						variant="outline"
						size="icon"
						aria-label={m.notifications_open_settings()}
						onclick={() => void goto(resolve('/settings?tab=notifications' as '/'))}
					>
						<ThemeIcon role="settings" class="size-4" />
					</Button>
				{/snippet}
			</Tip>
		</div>
	{/snippet}

	{#if inbox.error}
		<InlineNotice tone="error" message={inbox.error || m.notifications_load_failed()} class="mb-5">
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
			title={m.notifications_empty_title()}
			variant="muted"
		/>
	{:else if inbox.items.length > 0}
		<section bind:this={notificationList} tabindex="-1" aria-label={m.notifications_heading()}>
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
					class="text-destructive"
					disabled={bulkActionPending !== ''}
					onclick={() => (deleteDialogOpen = true)}
				>
					<ThemeIcon role="delete" class="size-4" />{m.notifications_delete_all()}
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
								class="mb-2 text-sm font-semibold text-foreground"
							>
								{group.label}
							</h2>
							<div class="divide-y rounded-lg border bg-card">
								{#each group.items as notification (notification.id)}
									{@const presentation = presentNotification(notification)}
									{@const typeIcon = notificationTopicIcon(notification.type)}
									{@const tone = notificationTopicTone(notification.type)}
									{@const typeLabel = isKnownNotificationTopic(notification.type)
										? notificationTopicLabel(notification.type)
										: ''}
									{@const fullTime = formatFullTimestamp(notification.created_at)}
									{@const unread = !notification.read_at}
									{@const canOpen = isSafeLocalNotificationHref(notification.href)}
									<article
										class="group flex w-full items-start gap-3 px-3 py-3 sm:px-4"
										aria-label={m.notifications_item_label({
											type: typeLabel || m.notifications_heading(),
											status: unread
												? m.notifications_status_unread()
												: m.notifications_status_read(),
											title: presentation.title,
											time: fullTime
										})}
										data-notification-id={notification.id}
										data-unread={unread}
									>
										<Tip label={typeLabel}>
											{#snippet trigger(tipProps)}
												<span
													{...tipProps}
													tabindex="-1"
													class={[
														'relative mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md',
														tone === 'error'
															? 'bg-destructive/10 text-destructive'
															: tone === 'warning'
																? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
																: 'bg-muted text-muted-foreground'
													]}
													aria-hidden="true"
												>
													{#if typeIcon.kind === 'protected'}
														<ProtectedIcon icon={typeIcon.role} class="size-4" />
													{:else}
														<ThemeIcon role={typeIcon.role} class="size-4" />
													{/if}
												</span>
											{/snippet}
										</Tip>
										<div class="min-w-0 flex-1">
											<div class="flex min-w-0 items-start gap-2">
												{#if canOpen}
													<button
														type="button"
														class={[
															'min-w-0 flex-1 rounded-sm text-start text-sm break-words hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
															unread ? 'font-semibold' : 'font-medium'
														]}
														disabled={readPending === notification.id}
														onclick={() => void openNotification(notification)}
													>
														{presentation.title}
													</button>
												{:else}
													<h3
														class={[
															'min-w-0 flex-1 text-sm break-words',
															unread ? 'font-semibold' : 'font-medium'
														]}
													>
														{presentation.title}
													</h3>
												{/if}
												<Tip label={fullTime}>
													{#snippet trigger(tipProps)}
														<time
															{...tipProps}
															tabindex="-1"
															datetime={notification.created_at}
															class="shrink-0 pt-0.5 text-xs text-muted-foreground"
														>
															{formatActivityTime(notification.created_at, nowMs)}
														</time>
													{/snippet}
												</Tip>
												{#if unread}
													<Tip label={m.notifications_status_unread()}>
														{#snippet trigger(tipProps)}
															<span
																{...tipProps}
																tabindex="-1"
																class="mt-1.5 size-2 shrink-0 rounded-full bg-primary"
																aria-hidden="true"
															></span>
														{/snippet}
													</Tip>
												{/if}
											</div>
											{#if presentation.body}
												<p
													class="mt-0.5 max-w-3xl text-sm leading-5 break-words text-muted-foreground"
												>
													{presentation.body}
												</p>
											{/if}
											{#if presentation.actions.length || unread}
												<div class="mt-2 flex flex-wrap items-center gap-2">
													{#each presentation.actions as action (`${action.label}:${action.href}:${action.operation}`)}
														<Button
															variant="outline"
															size="sm"
															disabled={actionPending !== ''}
															onclick={() => void runNotificationAction(notification, action)}
														>
															{action.label}
														</Button>
													{/each}
													{#if unread}
														<Button
															variant="ghost"
															size="sm"
															class={[
																'text-muted-foreground',
																presentation.actions.length === 0 && '-ms-2.5'
															]}
															disabled={readPending !== ''}
															onclick={() => void markNotificationRead(notification)}
														>
															<ThemeIcon role="check" class="size-4" />{m.notifications_mark_read()}
														</Button>
													{/if}
												</div>
											{/if}
										</div>
									</article>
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
						{inbox.loadingMore ? m.notifications_loading_more() : m.notifications_load_more()}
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
