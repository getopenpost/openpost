<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { formatFullTimestamp } from '#lib/relative-time.ts';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import ReviewStars from './review-stars.svelte';
	import { swipeRow, type SwipeSide } from './swipe-row.svelte.ts';
	import { compactTime } from './inbox-shared.svelte.ts';

	let {
		id,
		name,
		platform,
		avatarUrl,
		preview,
		stars,
		time,
		now,
		unread,
		mixed = true,
		followUp = false,
		replied = false,
		notSent = false,
		selected,
		onopen,
		ondone,
		onfollowup
	}: {
		id: string;
		name: string;
		platform: string;
		avatarUrl?: string;
		preview: string;
		stars?: number;
		time: string;
		now: number;
		unread: boolean;
		/** False when the filter shows unread items only, so a dot on each says nothing. */
		mixed?: boolean;
		followUp?: boolean;
		replied?: boolean;
		/** The last answer from here did not go out; its text waits in the reply field. */
		notSent?: boolean;
		selected: boolean;
		/** `keyboard` is true when Enter or Space opened it. */
		onopen: (keyboard: boolean) => void;
		/** Swiping toward the start. Omit where it does not apply. */
		ondone?: () => void;
		/** Swiping toward the end. */
		onfollowup?: () => void;
	} = $props();

	let side = $state<SwipeSide | null>(null);
	let armed = $state(false);
</script>

<li class="group/row relative overflow-hidden" data-swipe={side} data-armed={armed || undefined}>
	{#if side}
		<div
			class={[
				'absolute inset-0 flex items-center px-6 text-sm font-medium motion-safe:transition-colors motion-safe:duration-150',
				side === 'done' ? 'justify-end' : 'justify-start',
				armed ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
			]}
			aria-hidden="true"
		>
			<span class="flex items-center gap-2">
				<ThemeIcon role={side === 'done' ? 'check' : 'time'} class="size-5" />
				{side === 'done' ? m.common_done() : m.engagement_follow_up_filter()}
			</span>
		</div>
	{/if}
	<button
		type="button"
		data-inbox-row={id}
		data-unread={unread}
		aria-current={selected ? 'true' : undefined}
		class={[
			'relative flex min-h-[4.5rem] w-full touch-pan-y items-start gap-3 bg-background px-3 py-3 text-start outline-none select-none',
			'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:rounded-md',
			selected ? 'md:bg-secondary' : 'hover:bg-foreground/4 active:bg-foreground/8'
		]}
		onclick={(event) => onopen(event.detail === 0)}
		{@attach swipeRow({
			done: () => ondone,
			followUp: () => onfollowup,
			onmove: (next, ready) => {
				side = next;
				armed = ready;
			}
		})}
	>
		<SocialAccountAvatar {name} {platform} {avatarUrl} class="mt-0.5 shrink-0" />
		<span class="min-w-0 flex-1">
			<span class="flex items-baseline gap-2">
				<span
					class={[
						'min-w-0 flex-1 truncate text-ui-start text-sm',
						unread ? 'font-semibold' : 'font-medium'
					]}
					dir="auto"
				>
					{name}
				</span>
				<span class="sr-only">{getPlatformName(platform)}</span>
				<Tip label={formatFullTimestamp(time)}>
					{#snippet trigger(props)}
						<time
							{...props}
							tabindex="-1"
							datetime={time}
							class="shrink-0 text-xs text-muted-foreground tabular-nums"
						>
							{compactTime(time, now)}
						</time>
					{/snippet}
				</Tip>
			</span>
			<span class="mt-0.5 flex items-start gap-2">
				<span
					class={[
						'line-clamp-2 min-w-0 flex-1 text-ui-start text-sm leading-5 wrap-anywhere',
						unread ? 'text-foreground' : 'text-muted-foreground'
					]}
					dir="auto"
				>
					{#if stars}<ReviewStars {stars} class="me-1 align-[-0.1em]" />{/if}{preview}
				</span>
				<span class="mt-0.5 flex h-4 shrink-0 items-center gap-1.5 text-muted-foreground">
					{#if followUp}
						<ThemeIcon role="time" class="size-3.5 text-primary" />
						<span class="sr-only" data-testid="engagement-follow-up-badge">
							{m.engagement_follow_up_filter()}
						</span>
					{/if}
					{#if notSent}
						<span class="text-xs font-medium text-destructive">{m.messages_not_sent()}</span>
					{/if}
					{#if replied}
						<ThemeIcon role="reply" class="size-3.5" />
						<span class="sr-only">{m.engagement_replied()}</span>
					{/if}
					{#if unread}
						{#if mixed}<span class="size-2 rounded-full bg-primary"></span>{/if}
						<span class="sr-only">{m.notifications_status_unread()}</span>
					{/if}
				</span>
			</span>
		</span>
	</button>
</li>
