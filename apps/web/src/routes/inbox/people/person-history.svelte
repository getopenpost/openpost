<!-- What a person wrote here and what was answered, newest first. -->
<script lang="ts">
	import {
		personHistoryQueryOptions,
		type Person,
		type PersonMoment
	} from '@openpost/query-catalog';
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { Button } from '@openpost/ui/components/button';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { peopleQueryAPI } from '#lib/query/people.ts';
	import { formatFullTimestamp } from '#lib/relative-time.ts';
	import InboxRetryNotice from '../inbox-retry-notice.svelte';
	import { compactTime } from '../inbox-shared.svelte.ts';
	import ReviewStars from '../review-stars.svelte';

	let {
		workspaceId,
		person,
		current = '',
		now,
		onopen
	}: {
		workspaceId: string;
		person: Person;
		/** The item that is open beside this. */
		current?: string;
		now: number;
		onopen: (moment: PersonMoment) => void;
	} = $props();

	const query = createInfiniteQuery(() =>
		personHistoryQueryOptions(peopleQueryAPI, workspaceId, person.id)
	);
	const moments = $derived(query.data?.pages.flatMap((page) => page.items) ?? []);

	const currentMoment = $derived(
		current && moments.find((moment) => (moment.conversation_id || moment.id) === current)?.id
	);
	function about(moment: PersonMoment) {
		if (moment.post_title) return m.today_on_post({ post: moment.post_title });
		if (moment.kind === 'message') return m.feedback_message();
		return moment.kind === 'mention' ? m.people_mention() : m.preview_comment();
	}
</script>

{#snippet when(value: string)}
	<Tip label={formatFullTimestamp(value)}>
		{#snippet trigger(props)}
			<time
				{...props}
				tabindex="-1"
				datetime={value}
				class="shrink-0 text-xs text-muted-foreground tabular-nums"
			>
				{compactTime(value, now)}
			</time>
		{/snippet}
	</Tip>
{/snippet}

{#snippet ours(text: string | undefined, at: string | undefined)}
	<span class="flex items-start gap-2 text-sm leading-5 text-muted-foreground">
		<ThemeIcon role="reply" class="mt-0.5 size-3.5 shrink-0" />
		<span class="line-clamp-4 min-w-0 flex-1 text-ui-start wrap-anywhere" dir="auto">
			<span class="sr-only">{m.preview_you()}:</span>{text || m.engagement_replied()}
		</span>
		{#if at}{@render when(at)}{/if}
	</span>
{/snippet}

{#if query.isPending}
	<div
		class="space-y-4 px-(--history-inset,1rem) py-3"
		aria-busy="true"
		aria-label={m.common_loading()}
	>
		{#each { length: 4 }, row (row)}
			<div class="space-y-2"><Skeleton class="h-3 w-24" /><Skeleton class="h-4 w-full" /></div>
		{/each}
	</div>
{:else if query.isError && !moments.length}
	<InboxRetryNotice
		message={toUserMessage(query.error, m.people_history_failed())}
		onretry={() => void query.refetch()}
	/>
{:else}
	<ol data-testid="person-history">
		{#each moments as moment (moment.id)}
			{@const open = currentMoment === moment.id}
			<li class="border-b border-border/60 last:border-b-0">
				<button
					type="button"
					data-moment={moment.id}
					aria-current={open ? 'true' : undefined}
					class={[
						'flex w-full flex-col gap-1 rounded-sm px-(--history-inset,1rem) py-2.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
						open ? 'bg-secondary' : 'hover:bg-muted/60 active:bg-muted'
					]}
					onclick={() => onopen(moment)}
				>
					{#if moment.own}
						{@render ours(moment.text || m.people_attachment(), moment.at)}
					{:else}
						<span class="flex items-baseline gap-2">
							<span
								class="min-w-0 flex-1 truncate text-ui-start text-xs text-muted-foreground"
								dir="auto"
							>
								{about(moment)}
							</span>
							{@render when(moment.at)}
						</span>
						{#if moment.stars}<ReviewStars stars={moment.stars} class="text-sm leading-none" />{/if}
						{#if moment.text.trim()}
							<span class="line-clamp-4 text-ui-start text-sm leading-5 wrap-anywhere" dir="auto">
								{moment.text}
							</span>
						{:else if moment.attachments}
							<span class="text-sm text-muted-foreground">{m.people_attachment()}</span>
						{/if}
						{#if moment.answer}{@render ours(moment.answer.text, moment.answer.at)}{/if}
					{/if}
				</button>
			</li>
		{/each}
	</ol>
	{#if query.isFetchNextPageError}
		<InboxRetryNotice
			message={toUserMessage(query.error, m.people_history_failed())}
			onretry={() => void query.fetchNextPage()}
		/>
	{:else if query.hasNextPage}
		<div class="flex justify-center py-3">
			<Button
				variant="outline"
				size="sm"
				disabled={query.isFetchingNextPage}
				onclick={() => void query.fetchNextPage()}
			>
				{query.isFetchingNextPage ? m.common_loading() : m.engagement_load_older()}
			</Button>
		</div>
	{/if}
{/if}
