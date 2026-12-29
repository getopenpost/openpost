<script lang="ts">
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { notificationInbox, type Notification } from '#lib/stores/notifications.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { runNotificationAction } from '#lib/notification-actions.ts';
	import { showToast } from '#lib/toast.ts';
	import { notificationHref } from '#lib/notification-presentation.ts';
	import { groupNotificationsByDay, type NotificationStack } from '#lib/notification-groups.ts';
	import NotificationRow from './notification-row.svelte';
	import * as Popover from '@openpost/ui/components/popover';
	import { Button } from '@openpost/ui/components/button';
	import EmptyState from './empty-state.svelte';
	import InlineNotice from './inline-notice.svelte';
	import PageLoading from './page-loading.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let open = $state(false);
	let pending = $state('');
	let content = $state<HTMLDivElement | null>(null);
	let error = $state('');
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const inbox = $derived(notificationInbox.snapshot(workspaceId));
	const unreadCount = $derived(inbox.unreadCount);
	const unreadItems = $derived(inbox.items.filter((item) => !item.read_at));
	const days = $derived(open ? groupNotificationsByDay(unreadItems) : []);

	$effect(() => {
		void workspaceId;
		open = false;
		error = '';
	});

	async function markRead(input: { ids?: string[]; all?: boolean }) {
		const requestedWorkspace = workspaceId;
		if (!requestedWorkspace || pending) return false;
		const focused = content?.ownerDocument.activeElement;
		const focusedRow =
			focused instanceof HTMLElement ? focused.closest('[data-notification-id]') : null;
		const restoreFocus =
			focused instanceof HTMLElement &&
			content?.contains(focused) &&
			(input.all || input.ids?.includes(focusedRow?.getAttribute('data-notification-id') ?? ''));
		// Keep focus inside the popover before its focused row is disabled or removed.
		if (restoreFocus) content?.focus();
		pending = input.all ? 'all' : (input.ids?.[0] ?? '');
		error = '';
		const result = await notificationInbox.markRead(requestedWorkspace, input);
		pending = '';
		if (workspaceId !== requestedWorkspace) return false;
		if (!result.ok) {
			error = input.all ? m.notifications_mark_all_failed() : m.notifications_mark_read_failed();
		}
		await tick();
		if (restoreFocus && content && content.ownerDocument.activeElement === content) {
			const next = result.ok
				? (content.querySelector<HTMLElement>('[data-notification-id] button:not(:disabled)') ??
					content.querySelector<HTMLElement>('a[href]') ??
					content)
				: focused;
			if (next instanceof HTMLElement && next.isConnected) next.focus();
		}
		return result.ok;
	}

	const idsOf = (stack: NotificationStack) => stack.all.map(({ id }) => id);

	async function openNotification(stack: NotificationStack) {
		const requestedWorkspace = workspaceId;
		const href = notificationHref(stack.newest);
		if (!href || !(await markRead({ ids: idsOf(stack) }))) return;
		if (workspaceId !== requestedWorkspace) return;
		open = false;
		await goto(resolveAppPath(href));
	}

	async function runAction(
		stack: NotificationStack,
		action: NonNullable<Notification['actions']>[number]
	) {
		const requestedWorkspace = workspaceId;
		if (!requestedWorkspace || pending) return;
		pending = stack.id;
		const result = await runNotificationAction(requestedWorkspace, stack.newest, action);
		pending = '';
		if (workspaceId !== requestedWorkspace) return;
		if (result.kind === 'failed') error = result.message;
		else if (result.kind === 'retried') {
			showToast(result.message, 'success');
			await markRead({ ids: idsOf(stack) });
		} else if (result.kind === 'open') {
			if (!(await markRead({ ids: idsOf(stack) }))) return;
			open = false;
			await goto(resolveAppPath(result.href));
		}
	}
</script>

<Popover.Root
	bind:open
	onOpenChange={(nextOpen) => {
		if (nextOpen && workspaceId && !inbox.initialized && !inbox.loading && !inbox.error) {
			void notificationInbox.ensureLoaded(workspaceId);
		}
	}}
>
	<Popover.Trigger
		class="inline-flex h-8 min-w-8 shrink-0 items-center justify-center rounded-md px-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
		aria-label={m.notifications_bell_label({ count: unreadCount })}
		data-testid="sidebar-notifications"
	>
		<span class="relative inline-flex">
			<ThemeIcon role="notification" class="size-4" />
			{#if unreadCount > 0}
				<span
					class="absolute -end-0.5 -top-0.5 size-2 rounded-full border-2 border-background bg-primary"
					aria-hidden="true"
				></span>
			{/if}
		</span>
		{#if unreadCount > 0}
			<span class="ms-1.5 text-xs font-medium tabular-nums" aria-hidden="true"
				>{unreadCount > 99 ? '99+' : unreadCount}</span
			>
		{/if}
	</Popover.Trigger>
	<Popover.Content
		bind:ref={content}
		align="start"
		side="bottom"
		collisionPadding={8}
		class="flex max-h-[min(36rem,var(--bits-popover-content-available-height))] w-[min(24rem,calc(100vw-1rem))] flex-col overflow-hidden p-0"
		aria-label={m.common_notifications()}
		data-testid="notification-panel"
	>
		<div class="flex shrink-0 items-center justify-between gap-2 border-b p-3">
			<div class="min-w-0">
				<h2 class="text-sm font-semibold">{m.common_notifications()}</h2>
				<p class="text-xs text-muted-foreground" role="status">
					{unreadCount === 1
						? m.notifications_unread_count_one()
						: m.notifications_unread_count({ count: unreadCount })}
				</p>
			</div>
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={m.common_close()}
				onclick={() => (open = false)}><ThemeIcon role="close" class="size-4" /></Button
			>
		</div>
		<div class="min-h-0 overflow-y-auto overscroll-contain">
			{#if error || inbox.error}
				<div class="p-3">
					<InlineNotice
						tone="error"
						message={error || inbox.error || m.notifications_load_failed()}
					>
						{#snippet actions()}
							{#if inbox.error}<Button
									variant="outline"
									size="sm"
									disabled={inbox.loading}
									onclick={() => void notificationInbox.refresh(workspaceId)}
									>{m.common_retry()}</Button
								>{/if}
						{/snippet}
					</InlineNotice>
				</div>
			{/if}
			{#if !inbox.initialized && !inbox.error}
				<div class="p-3"><PageLoading layout="list" items={3} label={m.common_loading()} /></div>
			{:else if inbox.initialized && !inbox.error && unreadItems.length === 0}
				<div class="p-3">
					<EmptyState
						themeIconRole="notification"
						title={inbox.unreadCount === 0
							? m.common_you_re_all_caught_up()
							: m.notifications_no_results_title()}
						variant="muted"
						headingLevel={3}
					/>
				</div>
			{:else}
				{#each days as day (day.key)}
					<section aria-label={day.label}>
						<h3 class="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">{day.label}</h3>
						{#each day.items as stack (stack.id)}
							<NotificationRow
								{stack}
								mixed={false}
								disabled={pending !== ''}
								onOpen={(item) => void openNotification(item)}
								onAction={(item, action) => void runAction(item, action)}
								onMarkRead={(item) => void markRead({ ids: idsOf(item) })}
							/>
						{/each}
					</section>
				{/each}
			{/if}
			{#if inbox.nextCursor}
				<div class="p-3">
					<Button
						variant="outline"
						size="sm"
						class="w-full"
						disabled={inbox.loadingMore}
						onclick={() => void notificationInbox.loadMore(workspaceId)}
						>{inbox.loadingMore ? m.notifications_loading_more() : m.common_load_more()}</Button
					>
					{#if inbox.loadMoreError}<InlineNotice
							tone="error"
							message={m.notifications_load_more_failed()}
						/>{/if}
				</div>
			{/if}
		</div>
		<div class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t p-3">
			<Button
				variant="ghost"
				size="sm"
				disabled={unreadCount === 0 || pending !== ''}
				onclick={() => void markRead({ all: true })}>{m.common_mark_all_read()}</Button
			>
			<Button
				variant="outline"
				size="sm"
				href={resolve('/inbox/notifications?status=all' as '/')}
				onclick={() => (open = false)}>{m.notifications_reset_filter()}</Button
			>
		</div>
	</Popover.Content>
</Popover.Root>
