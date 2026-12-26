<!-- The people who come back most, and everything said with each. -->
<script lang="ts">
	import { regularsQueryOptions, type PersonMoment } from '@openpost/query-catalog';
	import { createQuery } from '@tanstack/svelte-query';
	import { tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { Button } from '@openpost/ui/components/button';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import EmptyState from '#lib/components/empty-state.svelte';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import InboxUpdates from '#lib/components/inbox-updates.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { triageCommand } from '#lib/inbox-triage.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { peopleQueryAPI } from '#lib/query/people.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import CommunicationsNavigation from '../communications-navigation.svelte';
	import ConversationHeader from '../conversation-header.svelte';
	import InboxPanes from '../inbox-panes.svelte';
	import InboxRetryNotice from '../inbox-retry-notice.svelte';
	import { focusRow, inboxSelection, relativeClock } from '../inbox-shared.svelte.ts';
	import { momentPath } from '../people/inbox-person.svelte.ts';
	import PersonHistory from '../people/person-history.svelte';
	import { personNotes } from '../people/person-notes.svelte.ts';
	import PersonStrip from '../people/person-strip.svelte';
	import { personName } from '../people/person-text.ts';
	import RegularRow from './regular-row.svelte';

	let { workspaceId }: { workspaceId: string } = $props();

	const periods = [
		{ value: '30', label: m.analytics_range_days({ days: 30 }) },
		{ value: '90', label: m.analytics_range_days({ days: 90 }) },
		{ value: '0', label: m.analytics_range_all() }
	] as const;
	let period = $state<(typeof periods)[number]['value']>('90');

	const query = createQuery(() =>
		regularsQueryOptions(peopleQueryAPI, workspaceId, Number(period))
	);
	const regulars = $derived([...(query.data ?? [])]);
	const selection = inboxSelection('person', () => regulars);
	const person = $derived(selection.item);
	const notes = personNotes(untrack(() => workspaceId));
	const clock = relativeClock();
	const canEdit = $derived(Boolean(workspaceCtx.currentWorkspace?.can_edit));

	function choose(next: typeof period) {
		period = next;
		selection.reset();
	}

	function open(id: string, keyboard: boolean) {
		selection.open(id);
		if (!keyboard) return;
		void tick().then(() =>
			document.querySelector<HTMLElement>('[data-inbox-conversation] button')?.focus()
		);
	}

	const go = (path: string) => void goto(resolveAppPath(path));

	function answerPath(waiting: { item_id?: string; conversation_id?: string }) {
		return momentPath({
			id: waiting.item_id ?? '',
			conversation_id: waiting.conversation_id
		});
	}

	function keys(event: KeyboardEvent) {
		const target = event.target;
		const command = triageCommand(
			event,
			(selector) => target instanceof Element && Boolean(target.closest(selector))
		);
		if (command === 'next' || command === 'previous') {
			const focused = document.activeElement
				?.closest('[data-inbox-row]')
				?.getAttribute('data-inbox-row');
			const index = regulars.findIndex(({ id }) => id === (selection.id || focused));
			const next = regulars[Math.max(0, index + (command === 'next' ? 1 : -1))];
			event.preventDefault();
			if (!next) return;
			if (selection.wide || selection.id) selection.open(next.id);
			void tick().then(() => focusRow(next.id));
		} else if (command === 'back' && selection.id) {
			event.preventDefault();
			leave();
		} else if (command === 'reply' && person?.waiting) {
			event.preventDefault();
			go(answerPath(person.waiting));
		}
	}

	function leave() {
		const id = selection.id;
		if (!selection.wide) selection.close();
		void tick().then(() => focusRow(id));
	}
</script>

<svelte:head>
	<title>{m.people_regulars()} · {appBranding.profile.display_name}</title>
</svelte:head>

<svelte:window onkeydown={keys} />

{#snippet navigation()}
	<CommunicationsNavigation active="regulars" />
{/snippet}

{#snippet tools()}
	<SegmentedControl
		options={periods}
		value={period}
		label={m.analytics_range_label()}
		testId="regulars-period"
		onchange={choose}
	/>
{/snippet}

<PageContainer
	title={m.common_inbox()}
	{navigation}
	{tools}
	headerActionLayout="inline"
	width="wide"
	contentLayout="fill"
	loading={query.isPending}
	loadingLayout="list"
	loadingItems={6}
>
	<div class="flex min-h-0 flex-1 flex-col gap-3">
		<InboxUpdates {workspaceId} view="comments" viewKey="regulars" />
		{#if query.isError}
			<InboxRetryNotice
				message={toUserMessage(query.error, m.people_regulars_failed())}
				onretry={() => void query.refetch()}
			/>
		{/if}
		{#if query.data && regulars.length === 0}
			<EmptyState
				themeIconRole="communications"
				title={m.people_regulars_empty()}
				description={m.people_regulars_empty_help()}
				actionLabel={period === '0' ? undefined : m.analytics_range_all()}
				onAction={period === '0' ? undefined : () => choose('0')}
				size="lg"
			/>
		{:else if query.data}
			<InboxPanes
				wide={selection.wide}
				open={Boolean(selection.id && person)}
				label={m.people_regulars()}
				conversationLabel={person
					? m.people_history_with({ name: personName(person) })
					: m.common_loading()}
				busy={query.isFetching}
			>
				{#snippet list()}
					<ol class="md:space-y-0.5 max-md:divide-y">
						{#each regulars as regular (regular.id)}
							<RegularRow
								{regular}
								now={clock.ms}
								selected={selection.wide && selection.id === regular.id}
								onopen={(keyboard) => open(regular.id, keyboard)}
							/>
						{/each}
					</ol>
				{/snippet}
				{#snippet conversation()}
					{#if person}
						{@const waiting = person.waiting}
						<ConversationHeader
							name={personName(person)}
							handle={person.handle}
							platform={person.platform}
							avatarUrl={person.avatar_url}
							onback={selection.wide ? undefined : leave}
						>
							{#snippet primary()}
								{#if waiting}
									<Button
										variant="outline"
										size="sm"
										class="max-md:px-3.5 [@media(pointer:coarse)]:h-11"
										aria-keyshortcuts="r"
										href={resolveAppPath(answerPath(waiting))}
										>{canEdit ? m.engagement_reply() : m.publication_menu_view()}</Button
									>
								{/if}
							{/snippet}
						</ConversationHeader>
						<PersonStrip {person} {notes} {canEdit} now={clock.ms} />
						{#key person.id}
							<div
								class="min-h-0 flex-1 overflow-y-auto overscroll-contain max-md:[--history-inset:0.75rem]"
							>
								<PersonHistory
									{workspaceId}
									{person}
									now={clock.ms}
									onopen={(moment: PersonMoment) => go(momentPath(moment))}
								/>
							</div>
						{/key}
					{/if}
				{/snippet}
			</InboxPanes>
		{/if}
	</div>
</PageContainer>
