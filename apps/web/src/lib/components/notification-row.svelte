<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { Notification } from '#lib/stores/notifications.svelte.ts';
	import type { NotificationStack } from '#lib/notification-groups.ts';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { getPlatformKey, getPlatformName } from '#lib/utils.ts';
	import {
		isKnownNotificationTopic,
		notificationTopicIcon,
		notificationTopicLabel,
		notificationTopicTone
	} from '#lib/notification-topics.ts';
	import { notificationHref, presentNotification } from '#lib/notification-presentation.ts';
	import { formatRelativeTime, formatClockTime, formatFullTimestamp } from '#lib/relative-time.ts';
	import { m } from '#lib/paraglide/messages.js';

	type NotificationAction = NonNullable<Notification['actions']>[number];

	interface Props {
		stack: NotificationStack;
		disabled?: boolean;
		/** False when only unread items show, so a dot on each would say nothing. */
		mixed?: boolean;
		now?: number;
		onOpen: (stack: NotificationStack) => void;
		onAction: (stack: NotificationStack, action: NotificationAction) => void;
		onMarkRead: (stack: NotificationStack) => void;
	}

	let {
		stack,
		disabled = false,
		mixed = true,
		now,
		onOpen,
		onAction,
		onMarkRead
	}: Props = $props();

	const notification = $derived(stack.newest);
	const presentation = $derived(presentNotification(notification, stack.all));
	const subject = $derived(notification.subject);
	let missingPicture = $state('');
	const picture = $derived(
		subject?.post_media_id && subject.post_media_id !== missingPicture ? subject.post_media_id : ''
	);
	const icon = $derived(notificationTopicIcon(notification.type));
	const tone = $derived(notificationTopicTone(notification.type));
	const toneClass = $derived(
		tone === 'error'
			? 'text-destructive'
			: tone === 'warning'
				? 'text-amber-700 dark:text-amber-400'
				: 'text-muted-foreground'
	);
	// The badge on the picture names the network; YouTube's mark is too fine for one.
	const networkName = $derived(
		subject?.person && subject.platform ? getPlatformName(subject.platform) : ''
	);
	const unread = $derived(!notification.read_at);
	const href = $derived(notificationHref(notification));
	const fullTime = $derived(formatFullTimestamp(notification.created_at));
	// Rows sit under their day, so an older one only needs its time.
	const shownTime = $derived.by(() => {
		const arrived = new Date(notification.created_at);
		return (now ?? Date.now()) - arrived.getTime() < 86_400_000
			? formatRelativeTime(notification.created_at, now)
			: formatClockTime(arrived);
	});
	// The row already opens its item, so only a fix or a different place earns a button.
	const actions = $derived(
		presentation.actions.filter(
			(action) =>
				Boolean(action.operation) ||
				tone === 'warning' ||
				(action.href ?? notification.href) !== href
		)
	);
</script>

<article
	class={[
		'group @container relative flex w-full items-start gap-3 px-3 py-2.5',
		href && 'hover:bg-foreground/4'
	]}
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
	{#snippet topicIcon(size: string)}
		{#if icon.kind === 'protected'}
			<ProtectedIcon icon={icon.role} class={size} />
		{:else}
			<ThemeIcon role={icon.role} class={size} />
		{/if}
	{/snippet}
	{#if subject?.person && subject.platform}
		<SocialAccountAvatar
			name={subject.person}
			platform={subject.platform}
			avatarUrl={subject.person_avatar_url}
			class="mt-0.5"
		/>
	{:else}
		<span
			class={[
				'relative mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted/60',
				toneClass
			]}
			aria-hidden="true"
		>
			{#if picture}
				<MediaPreviewImage
					mediaId={picture}
					alt=""
					thumbnailSize="sm"
					class="size-full rounded-md object-cover"
					onMissing={() => (missingPicture = picture)}
				/>
				<span
					class="absolute -end-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-background"
					>{@render topicIcon('size-3.5')}</span
				>
			{:else}
				{@render topicIcon('size-4')}
			{/if}
		</span>
	{/if}
	<!-- Where the row is narrow the title keeps the whole line and the time follows the text. -->
	<div class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
		{#if href}
			<!-- The whole row opens it; the buttons sit above this layer. -->
			<button
				type="button"
				class={[
					'min-h-0! min-w-0 grow basis-full text-start text-sm/5 break-words outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset @lg:basis-0',
					unread ? 'font-medium' : 'text-muted-foreground'
				]}
				{disabled}
				onclick={() => onOpen(stack)}
			>
				{presentation.title}
			</button>
		{:else}
			<h3
				class={[
					'min-w-0 grow basis-full text-sm/5 break-words @lg:basis-0',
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
					class="relative order-2 shrink-0 text-xs/5 text-muted-foreground tabular-nums @lg:order-none"
					>{shownTime}</time
				>
			{/snippet}
		</Tip>
		{#if presentation.body}
			<p class="order-1 line-clamp-2 basis-full text-sm/5 break-words text-muted-foreground">
				<bdi>{presentation.body}</bdi>
			</p>
		{/if}
		{#if networkName}
			<p
				class={getPlatformKey(subject?.platform ?? '') === 'youtube'
					? 'order-1 basis-full text-xs text-muted-foreground'
					: 'sr-only'}
			>
				{networkName}
			</p>
		{/if}
		{#if actions.length > 0}
			<div class="relative order-3 mt-1.5 flex basis-full flex-wrap gap-2">
				{#each actions as action (`${action.label}:${action.href}:${action.operation}`)}
					<Button variant="outline" size="sm" {disabled} onclick={() => onAction(stack, action)}
						>{action.label}</Button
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
						onclick={() => onMarkRead(stack)}
					>
						{#if mixed}
							<span
								class="size-2 rounded-full bg-primary group-hover:hidden group-focus-visible/read:hidden"
								aria-hidden="true"
							></span>
							<ThemeIcon
								role="check"
								class="hidden size-4 group-hover:block group-focus-visible/read:block"
							/>
						{:else}
							<ThemeIcon
								role="check"
								class="size-4 opacity-0 group-hover:opacity-100 group-focus-visible/read:opacity-100 [@media(pointer:coarse)]:opacity-100"
							/>
						{/if}
					</button>
				{/snippet}
			</Tip>
		{/if}
	</div>
</article>
