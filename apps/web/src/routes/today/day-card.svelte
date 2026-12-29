<!-- One post on the line: when, how it stands, its first words, where it goes. -->
<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { resolveAppPath } from '#lib/app-path.ts';
	import type { SocialAccount } from '#lib/api/client.ts';
	import type { CalendarDrag } from '#lib/calendar/calendar-drag.svelte.ts';
	import { shortDraftTitle } from '#lib/calendar/draft-plan.ts';
	import { postStateLabel, type PostState } from '#lib/calendar/calendar-item.ts';
	import PostStateMark from '#lib/calendar/post-state-mark.svelte';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import PostPicture from '#lib/components/post-picture.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatClockTime } from '#lib/relative-time.ts';
	import { postNetworks } from '../publications/post-item.ts';
	import PostNetworks from '../publications/post-networks.svelte';
	import { headlineLabel, timeUntil } from '../publications/post-time.ts';
	import type { PostStop } from './day.ts';

	let {
		stop,
		accounts,
		timeZone,
		now,
		drag,
		entries,
		onkeys,
		onpress
	}: {
		stop: PostStop;
		accounts: SocialAccount[];
		timeZone: string;
		now: number;
		drag: CalendarDrag;
		entries: () => ObjectMenuEntry[];
		onkeys: (event: KeyboardEvent) => void;
		onpress: (event: PointerEvent) => void;
	} = $props();

	const { post, item, state } = $derived(stop);
	const words = $derived(post.words || m.common_untitled_post());
	const networks = $derived(postNetworks(post.destinations, accounts));
	const metric = $derived(post.publication.headline_metric);
	const soon = $derived(state === 'next' && Date.parse(stop.at) - now < 3_600_000);
	const mark = $derived<PostState>(
		state === 'sent' ? 'published' : state === 'next' || state === 'later' ? 'scheduled' : state
	);
	const label = $derived(
		state === 'next'
			? soon
				? timeUntil(stop.at, now)
				: m.sidebar_up_next()
			: state === 'sent' && metric
				? headlineLabel(metric)
				: state === 'draft'
					? m.activity_status_draft()
					: postStateLabel(mark)
	);
	const time = $derived(formatClockTime(stop.at, timeZone));
</script>

<ContextMenu.Root>
	<ContextMenu.Trigger>
		{#snippet child({ props })}
			<div
				{...props}
				class={['card', state, drag.item?.key === item.key && 'moving']}
				class:landing={drag.landing === item.key}
				data-today-card={state}
			>
				<a
					href={resolveAppPath(item.href)}
					class="open"
					class:movable={item.movable}
					draggable="false"
					data-day-stop
					data-day-key={item.key}
					aria-label={[time, label, words].join(', ')}
					aria-keyshortcuts={item.movable ? 'Alt+ArrowLeft Alt+ArrowRight' : undefined}
					onpointerdown={onpress}
					onkeydown={onkeys}
					onblur={() => drag.blur(item)}
					ondragstart={(event) => event.preventDefault()}
				></a>
				<span class="head">
					<time datetime={stop.at}>{time}</time>
					<span class="state"><PostStateMark state={mark} class="size-3.5 shrink-0" />{label}</span>
				</span>
				<span class="body">
					<span class="words" dir="auto">{words}</span>
					<PostPicture publication={post.publication} class="size-10" />
				</span>
				<span class="foot">
					<PostNetworks {networks} limit={4} />
					<ObjectActionsMenu
						label={m.publication_menu_actions_for({ title: shortDraftTitle(words, 40) })}
						entries={entries()}
						class="relative z-1 -my-1 ms-auto -me-1.5"
					/>
				</span>
			</div>
		{/snippet}
	</ContextMenu.Trigger>
	<ContextMenu.Content class="min-w-52">
		<ObjectMenuEntries kind="context" entries={entries()} />
	</ContextMenu.Content>
</ContextMenu.Root>

<style>
	.card {
		position: relative;
		display: flex;
		height: 100%;
		min-width: 0;
		flex-direction: column;
		gap: 0.25rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--card);
		padding: 0.5rem 0.75rem;
		transition: border-color 160ms ease-out;
	}
	.open {
		position: absolute;
		inset: 0;
		border-radius: inherit;
		outline: none;
		-webkit-touch-callout: none;
		user-select: none;
	}
	.open:focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	.movable {
		cursor: grab;
	}
	.card:hover {
		border-color: color-mix(in oklch, var(--foreground) 24%, var(--border));
	}
	.sent {
		background: var(--background);
	}
	.next {
		border-color: var(--primary);
	}
	.draft {
		border-style: dashed;
	}
	.failed {
		border-color: color-mix(in oklch, var(--destructive) 55%, var(--border));
	}
	.moving {
		opacity: 0.35;
	}
	.landing {
		opacity: 0;
	}
	.head {
		display: flex;
		min-width: 0;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
		line-height: 1.25rem;
		white-space: nowrap;
	}
	.head time {
		font-weight: 500;
	}
	.state {
		display: inline-flex;
		min-width: 0;
		align-items: center;
		gap: 0.25rem;
		overflow: hidden;
		color: var(--muted-foreground);
	}
	.next .state {
		color: var(--foreground);
		font-weight: 500;
	}
	.failed .state {
		color: var(--destructive);
	}
	.body {
		display: flex;
		min-height: 2.5rem;
		flex: 1;
		gap: 0.625rem;
	}
	.words {
		display: -webkit-box;
		min-width: 0;
		max-height: 2.5rem;
		flex: 1;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		font-size: 0.875rem;
		line-height: 1.25rem;
		overflow-wrap: anywhere;
	}
	.sent .words {
		color: var(--muted-foreground);
	}
	.foot {
		display: flex;
		align-items: center;
		min-height: 1.5rem;
	}
	.head,
	.body,
	.foot > :global(:first-child) {
		pointer-events: none;
	}
</style>
