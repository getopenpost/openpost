<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { Notification } from '#lib/stores/notifications.svelte.ts';
	import {
		isKnownNotificationTopic,
		notificationTopicIcon,
		notificationTopicLabel,
		notificationTopicTone
	} from '#lib/notification-topics.ts';
	import { notificationHref, presentNotification } from '#lib/notification-presentation.ts';
	import { formatActivityTime, formatClockTime, formatFullTimestamp } from '#lib/relative-time.ts';
	import { m } from '#lib/paraglide/messages.js';

	type NotificationAction = NonNullable<Notification['actions']>[number];

	interface Props {
		notification: Notification;
		disabled?: boolean;
		now?: number;
		onOpen: (notification: Notification) => void;
		onAction: (notification: Notification, action: NotificationAction) => void;
		onMarkRead: (notification: Notification) => void;
	}

	let { notification, disabled = false, now, onOpen, onAction, onMarkRead }: Props = $props();

	const presentation = $derived(presentNotification(notification));
	const icon = $derived(notificationTopicIcon(notification.type));
	const tone = $derived(notificationTopicTone(notification.type));
	const unread = $derived(!notification.read_at);
	const href = $derived(notificationHref(notification));
	const fullTime = $derived(formatFullTimestamp(notification.created_at));
	// Rows sit under their day, so an older one only needs its time.
	const shownTime = $derived.by(() => {
		const arrived = new Date(notification.created_at);
		return (now ?? Date.now()) - arrived.getTime() < 86_400_000
			? formatActivityTime(notification.created_at, now)
			: formatClockTime(arrived);
	});
	// The row already opens its item, so only a fix or a different place earns a button.
	const actions = $derived(
		presentation.actions.filter(
			(action) =>
				Boolean(action.operation) ||
				tone === 'error' ||
				tone === 'warning' ||
				(action.href ?? notification.href) !== href
		)
	);
</script>

<article
	class={['group relative flex w-full items-start gap-3 px-3 py-2.5', href && 'hover:bg-accent/60']}
	aria-label={m.notifications_item_label({
		type: isKnownNotificationTopic(notification.type)
			? notificationTopicLabel(notification.type)
			: m.common_notifications(),
		status: unread ? m.notifications_status_unread() : m.notifications_status_read(),
		title: presentation.title,
		time: fullTime
	})}
	data-notification-id={notification.id}
	data-unread={unread}
>
	<span
		class={[
			'mt-0.5 flex size-4 shrink-0 items-center justify-center',
			tone === 'error'
				? 'text-destructive'
				: tone === 'warning'
					? 'text-amber-700 dark:text-amber-400'
					: 'text-muted-foreground'
		]}
		aria-hidden="true"
	>
		{#if icon.kind === 'protected'}
			<ProtectedIcon icon={icon.role} class="size-4" />
		{:else}
			<ThemeIcon role={icon.role} class="size-4" />
		{/if}
	</span>
	<div class="min-w-0 flex-1">
		<div class="flex min-w-0 items-baseline gap-2">
			{#if href}
				<!-- The whole row opens it; the buttons sit above this layer. -->
				<button
					type="button"
					class={[
						'min-h-0! min-w-0 flex-1 text-start text-sm/5 break-words outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset',
						unread ? 'font-medium' : 'text-muted-foreground'
					]}
					{disabled}
					onclick={() => onOpen(notification)}
				>
					{presentation.title}
				</button>
			{:else}
				<h3
					class={[
						'min-w-0 flex-1 text-sm/5 break-words',
						unread ? 'font-medium' : 'font-normal text-muted-foreground'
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
						class="relative shrink-0 text-xs text-muted-foreground tabular-nums">{shownTime}</time
					>
				{/snippet}
			</Tip>
		</div>
		{#if presentation.body}
			<p class="line-clamp-2 text-sm/5 break-words text-muted-foreground">{presentation.body}</p>
		{/if}
		{#if actions.length > 0}
			<div class="relative mt-2 flex w-fit flex-wrap gap-2">
				{#each actions as action (`${action.label}:${action.href}:${action.operation}`)}
					<Button
						variant="outline"
						size="sm"
						{disabled}
						onclick={() => onAction(notification, action)}>{action.label}</Button
					>
				{/each}
			</div>
		{/if}
	</div>
	<!-- The unread dot is its own control: hovering or focusing it shows what it does. -->
	<div class="flex w-5 shrink-0 justify-center">
		{#if unread}
			<Tip label={m.notifications_mark_read()}>
				{#snippet trigger(tipProps)}
					<button
						{...tipProps}
						type="button"
						class="group/read relative -my-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:size-11"
						aria-label={m.notifications_mark_read()}
						{disabled}
						onclick={() => onMarkRead(notification)}
					>
						<span
							class="size-2 rounded-full bg-primary group-hover:hidden group-focus-visible/read:hidden"
							aria-hidden="true"
						></span>
						<ThemeIcon
							role="check"
							class="hidden size-4 group-hover:block group-focus-visible/read:block"
						/>
					</button>
				{/snippet}
			</Tip>
		{/if}
	</div>
</article>
