<!-- Everything that waits for this person, in one list. What is settled says so and leaves. -->
<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import { slide } from 'svelte/transition';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import {
		inboxQueryKeys,
		publicationReviewKeys,
		todayQueryKeys,
		type PublicationReview,
		type Today
	} from '@openpost/query-catalog';
	import { reducedMotion } from '@openpost/ui/motion';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { client, type SocialAccount } from '#lib/api/client.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { shortDraftTitle } from '#lib/calendar/draft-plan.ts';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import OpenNetworkButton from '#lib/components/open-network-button.svelte';
	import PostPicture from '#lib/components/post-picture.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { createComposerPublicationClient } from '#lib/composer/publication-client.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { authorName } from '#lib/person-name.ts';
	import { retryDestinations } from '#lib/publications/post-retry.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { formatClockTime } from '#lib/relative-time.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import ReplyWatch from '../inbox/engagement/reply-watch.svelte';
	import { KeptMap, keptText } from '#lib/kept-map.svelte.ts';
	import type { PostCommands } from '../publications/post-commands.svelte.ts';
	import { postFix } from '../publications/post-failures.ts';
	import {
		failedDestinations,
		postItem,
		postNetworks,
		type PostItem
	} from '../publications/post-item.ts';
	import PostNetworks from '../publications/post-networks.svelte';
	import { momentLabel } from '../publications/post-time.ts';
	import { needs, type Need, type WaitingPerson } from './needs-you.ts';
	import MessageRow from './message-row.svelte';
	import ReplyRow from './reply-row.svelte';

	let {
		workspaceId,
		today,
		accounts,
		reviews,
		commands,
		canManageAccounts,
		requiresReview,
		now
	}: {
		workspaceId: string;
		today: Today;
		accounts: SocialAccount[];
		reviews: PublicationReview[];
		commands: PostCommands;
		canManageAccounts: boolean;
		requiresReview: boolean;
		now: number;
	} = $props();

	const CONFIRM = 900;
	const REVIEWS = 3;

	// The same store the Inbox writes to, so a reply started there is here too.
	const words = untrack(
		() => new KeptMap(workspaceId, 'engagement:replies', keptText, (text) => Boolean(text.trim()))
	);
	/** Settled a moment ago: still in its place, saying what happened. */
	const settled = new SvelteMap<string, { need: Need; text: string; at: number }>();
	/** Settled and gone, until the next read agrees. */
	const gone = new SvelteSet<string>();
	const busy = new SvelteSet<string>();
	const problems = new SvelteMap<string, string>();
	const sending = new SvelteMap<string, { person: WaitingPerson; jobId: string; text: string }>();
	/** Replies the network refused after they left the list. */
	const returned = new SvelteMap<string, WaitingPerson>();
	const timers = new Map<string, ReturnType<typeof setTimeout>>();
	let list = $state<HTMLElement>();
	let disposed = false;
	onDestroy(() => {
		disposed = true;
		timers.forEach(clearTimeout);
	});

	const canEdit = $derived(commands.canEdit);
	const found = $derived(
		needs({ today, accounts, reviews, canEdit, canManageAccounts, requiresReview, now })
	);
	const all = $derived.by(() => {
		const known = new Set(found.map(({ key }) => key));
		const back = [...returned.values()]
			.map((person): Need => ({ kind: 'reply', key: `reply:${person.id}`, person }))
			.filter(({ key }) => !known.has(key));
		return [...back, ...found];
	});
	const waiting = $derived(all.filter(({ key }) => !gone.has(key) && !settled.has(key)));
	const reviewKeys = $derived(waiting.filter(({ kind }) => kind === 'review').slice(0, REVIEWS));
	const rows = $derived.by(() => {
		const shown = waiting.filter((need) => need.kind !== 'review' || reviewKeys.includes(need));
		// A settled row keeps the place it had.
		for (const { need, at } of [...settled.values()].sort((a, b) => a.at - b.at))
			shown.splice(Math.min(at, shown.length), 0, need);
		return shown;
	});

	// Once the server no longer lists something, it may come back as a new thing.
	$effect(() => {
		const known = new Set(all.map(({ key }) => key));
		untrack(() => {
			for (const key of gone) if (!known.has(key)) gone.delete(key);
		});
	});

	const shownOf = (kind: Need['kind']) => found.filter((need) => need.kind === kind).length;
	const more = $derived({
		failed: canEdit ? Math.max(0, today.failed.total - (today.failed.posts?.length ?? 0)) : 0,
		waiting: Math.max(0, (today.waiting?.total ?? 0) - shownOf('reply')),
		chats: Math.max(0, (today.chats?.total ?? 0) - shownOf('message')),
		reviews: Math.max(0, waiting.filter(({ kind }) => kind === 'review').length - REVIEWS)
	});
	const count = $derived(waiting.length + more.failed + more.waiting + more.chats);

	function settle(need: Need, text: string) {
		if (disposed) return;
		clearTimeout(timers.get(need.key));
		const at = Math.max(
			0,
			rows.findIndex(({ key }) => key === need.key)
		);
		settled.set(need.key, { need, text, at });
		const timer = setTimeout(async () => {
			timers.delete(need.key);
			const row = list?.querySelector(`[data-need="${CSS.escape(need.key)}"]`);
			const next = row?.nextElementSibling ?? row?.previousElementSibling;
			// The button that was pressed is gone, so the keyboard goes on with what follows.
			const lost = !document.activeElement || document.activeElement === document.body;
			gone.add(need.key);
			settled.delete(need.key);
			await tick();
			if (lost) next?.querySelector<HTMLElement>('button:not(:disabled), a[href]')?.focus();
		}, CONFIRM);
		timers.set(need.key, timer);
	}

	async function act(need: Need, fallback: string, run: () => Promise<string | undefined>) {
		if (busy.has(need.key)) return;
		const session = captureQueryMutationSession();
		busy.add(need.key);
		problems.delete(need.key);
		try {
			const done = await run();
			if (done && queryMutationSessionIsCurrent(session)) settle(need, done);
		} catch (cause) {
			if (queryMutationSessionIsCurrent(session))
				problems.set(need.key, toUserMessage(cause, fallback));
		} finally {
			busy.delete(need.key);
		}
	}

	const retry = (need: Extract<Need, { kind: 'failed' }>, post: PostItem) => {
		const fix = postFix(post, now);
		if (!fix) return;
		void act(need, m.activity_delivery_failed(), async () =>
			(await retryDestinations(post.publication, fix.destinations))
				? m.today_settled_sending()
				: undefined
		);
	};

	const schedule = (need: Extract<Need, { kind: 'blocked' }>) =>
		act(need, m.calendar_schedule_draft_failed(), async () => {
			const { id, revision, scheduled_at: at = '' } = need.post.publication;
			await createComposerPublicationClient(workspaceId).schedule(id, revision);
			ui.invalidatePublications(
				{ workspaceId, scopes: ['activity', 'calendar', 'drafts'] },
				{ immediate: true }
			);
			return m.post_life_scheduled({ time: formatClockTime(at, today.timezone) });
		});

	const approve = (need: Extract<Need, { kind: 'review' }>) =>
		act(need, m.review_failed(), async () => {
			const { id, publication_id, epoch } = need.review;
			const { error } = await client.PUT('/publications/{id}/reviews/{review_id}', {
				params: { path: { id: publication_id, review_id: id } },
				body: { expected_epoch: epoch, decision: 'approved', feedback: '' }
			});
			if (error) throw error;
			queryClient.setQueryData<{ items: PublicationReview[] }>(
				publicationReviewKeys.inbox(workspaceId),
				(current) =>
					current ? { ...current, items: current.items.filter((item) => item.id !== id) } : current
			);
			void queryClient.invalidateQueries({
				queryKey: publicationReviewKeys.all(workspaceId),
				refetchType: 'none'
			});
			void queryClient.invalidateQueries({ queryKey: todayQueryKeys.today(workspaceId) });
			return m.engagement_review_approved();
		});

	function sent(need: Extract<Need, { kind: 'reply' }>, jobId: string, text: string) {
		const { person } = need;
		words.delete(person.id);
		problems.delete(need.key);
		returned.delete(person.id);
		if (jobId) sending.set(person.id, { person, jobId, text });
		settle(need, m.engagement_replied());
		// The day is only read again when more people wait than it lists.
		const day = queryClient.setQueryData<Today>(todayQueryKeys.today(workspaceId), (current) => {
			if (!current?.waiting?.items) return current;
			const items = current.waiting.items.filter((item) => item.id !== person.id);
			if (items.length === current.waiting.items.length) return current;
			return {
				...current,
				waiting: {
					...current.waiting,
					items,
					total: Math.max(0, current.waiting.total - 1)
				}
			};
		});
		const othersWait = (day?.waiting?.total ?? 0) > (day?.waiting?.items?.length ?? 0);
		// The answer went out; marking the message read only tidies the Inbox.
		void client
			.POST('/engagement/state', {
				body: { workspace_id: workspaceId, ids: [person.id], read: true }
			})
			.catch(() => undefined)
			.finally(() => {
				void queryClient.invalidateQueries({
					queryKey: inboxQueryKeys.engagementRoot(workspaceId),
					refetchType: 'none'
				});
				void queryClient.invalidateQueries({ queryKey: inboxQueryKeys.summary(workspaceId) });
				void queryClient.invalidateQueries({
					queryKey: todayQueryKeys.today(workspaceId),
					refetchType: othersWait ? 'active' : 'none'
				});
			});
	}

	function replySettled(id: string, ok: boolean) {
		const reply = sending.get(id);
		sending.delete(id);
		if (ok || !reply) return;
		const key = `reply:${id}`;
		// A fast refusal can arrive while the sent confirmation is still on screen.
		clearTimeout(timers.get(key));
		timers.delete(key);
		words.set(id, reply.text);
		returned.set(id, reply.person);
		problems.set(key, m.inbox_reply_not_sent());
		settled.delete(key);
		gone.delete(key);
		showToast(m.inbox_reply_to_not_sent({ name: authorName(reply.person) }), 'error');
	}

	const accountHref = (id: string) =>
		resolveAppPath(`/settings?tab=accounts&account_id=${encodeURIComponent(id)}`);
	const postHref = (id: string) => resolveAppPath(`/publications/${encodeURIComponent(id)}`);
	const blockedText = {
		approval: m.today_waits_for_approval,
		changes: m.today_waits_for_changes,
		schedule: m.today_waits_for_schedule
	};
</script>

{#snippet problem(key: string)}
	{#if problems.has(key)}
		<p class="text-xs text-destructive" role="alert">{problems.get(key)}</p>
	{/if}
{/snippet}

{#snippet postRow(post: PostItem, detail: string, tone: string, time: string)}
	<PostPicture publication={post.publication} class="size-10 max-sm:hidden" />
	<div class="min-w-0 flex-1 basis-56">
		<a
			href={postHref(post.id)}
			class="line-clamp-1 text-ui-start text-sm font-medium [overflow-wrap:anywhere] hover:underline"
			dir="auto"
		>
			{post.words || m.common_untitled_post()}
		</a>
		<p class="line-clamp-2 text-sm [overflow-wrap:anywhere] {tone}">{detail}</p>
		{#if time}<p class="text-xs text-muted-foreground tabular-nums">{time}</p>{/if}
	</div>
{/snippet}

{#snippet failed(need: Extract<Need, { kind: 'failed' }>)}
	{@const { post } = need}
	{@const fix = postFix(post, now)}
	{@const refused = failedDestinations(post)}
	{@const account = fix?.destinations[0]?.social_account_id ?? ''}
	{@render postRow(
		post,
		refused[0]?.error_message || m.activity_unknown_failure(),
		'text-destructive',
		momentLabel(post.publication.scheduled_at || post.publication.updated_at, today.timezone, now)
	)}
	<PostNetworks networks={postNetworks(refused, accounts)} />
	{#if fix?.fix === 'review'}
		<OpenNetworkButton destination={fix.destinations[0]} />
	{:else if fix?.fix === 'reconnect'}
		<Button variant="outline" size="sm" href={accountHref(account)}>
			{m.common_reconnect_account()}
		</Button>
	{:else if fix?.fix === 'retry'}
		<Button
			variant="outline"
			size="sm"
			disabled={busy.has(need.key)}
			onclick={() => retry(need, post)}
		>
			{m.publication_delivery_retry()}
		</Button>
	{:else if fix?.fix === 'edit'}
		<Button
			variant="outline"
			size="sm"
			disabled={commands.retrying.has(post.id)}
			onclick={() => void commands.editCopy(post)}
		>
			{m.publication_delivery_edit_retry()}
		</Button>
	{/if}
	<ObjectActionsMenu
		label={m.publication_menu_actions_for({
			title: shortDraftTitle(post.words || m.common_untitled_post(), 40)
		})}
		entries={commands.menu(post)}
		class="-me-2"
	/>
{/snippet}

{#snippet content(need: Need)}
	{#if need.kind === 'reply'}
		<div class="w-full">
			<ReplyRow
				person={need.person}
				canReply={canEdit && need.person.can_reply}
				bind:text={() => words.get(need.person.id) ?? '', (text) => words.set(need.person.id, text)}
				problem={problems.get(need.key) ?? ''}
				{now}
				onsent={(jobId, text) => sent(need, jobId, text)}
			/>
		</div>
	{:else if need.kind === 'message'}
		<div class="w-full"><MessageRow conversation={need.conversation} {now} /></div>
	{:else if need.kind === 'failed'}
		{@render failed(need)}
	{:else if need.kind === 'account'}
		{@const { account, next } = need}
		{@const platform = getPlatformName(account.platform)}
		{@const name =
			account.alias ||
			formatSocialAccountName(account.account_username, account.platform) ||
			platform}
		<SocialAccountAvatar
			{name}
			platform={account.platform}
			avatarUrl={account.account_avatar_url}
		/>
		<div class="min-w-0 flex-1 basis-56">
			<p class="text-sm font-medium [overflow-wrap:anywhere]">
				{m.today_account_stopped({ account: name })}
			</p>
			<p class="text-sm text-muted-foreground">
				{next?.scheduled_at
					? m.today_waits_for_account({
							time: formatClockTime(next.scheduled_at, today.timezone),
							platform
						})
					: m.today_account_stopped_reason({ platform })}
			</p>
		</div>
		<Button variant="outline" size="sm" href={accountHref(account.id)}>
			{m.common_reconnect_account()}
		</Button>
	{:else if need.kind === 'blocked'}
		{@render postRow(
			need.post,
			blockedText[need.reason]({
				time: formatClockTime(need.post.publication.scheduled_at ?? '', today.timezone)
			}),
			'text-muted-foreground',
			''
		)}
		{@render problem(need.key)}
		{#if need.reason === 'schedule'}
			<Button
				variant="outline"
				size="sm"
				disabled={busy.has(need.key)}
				onclick={() => schedule(need)}
			>
				{m.compose_schedule()}
			</Button>
		{:else}
			<Button variant="outline" size="sm" href={postHref(need.post.id)}>
				{m.publication_menu_view()}
			</Button>
		{/if}
	{:else}
		{@const by = need.review.requested_by_name}
		{@render postRow(
			postItem(need.review.snapshot),
			need.review.note ||
				(by ? m.today_asks_approval({ name: by }) : m.today_asks_approval_unnamed()),
			'text-muted-foreground',
			need.review.snapshot.scheduled_at
				? momentLabel(need.review.snapshot.scheduled_at, today.timezone, now)
				: ''
		)}
		{@render problem(need.key)}
		<Button variant="ghost" size="sm" href={resolveAppPath('/review')}>
			{m.publication_menu_view()}
		</Button>
		<Button variant="outline" size="sm" disabled={busy.has(need.key)} onclick={() => approve(need)}>
			{m.cli_authorize_approve()}
		</Button>
	{/if}
{/snippet}

{#snippet further(href: string, text: string)}
	<li class="border-t">
		<a
			href={resolveAppPath(href)}
			class="flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
		>
			{text}<ThemeIcon role="chevron-right" class="size-4" />
		</a>
	</li>
{/snippet}

<section aria-labelledby="today-needs" data-testid="today-needs">
	<h2 id="today-needs" class="mb-1 flex items-baseline gap-2 text-base font-semibold">
		{m.today_needs_you()}
		{#if count > 0}
			<span
				class="text-sm font-normal text-muted-foreground tabular-nums"
				data-testid="today-count"
			>
				{count}
			</span>
		{/if}
	</h2>
	{#if count === 0 && settled.size === 0}
		<p class="clear" data-testid="today-clear">
			<ThemeIcon role="check" class="size-5 text-success-foreground" />{m.today_all_clear()}
		</p>
	{:else}
		<ul bind:this={list}>
			{#each rows as need (need.key)}
				{@const done = settled.get(need.key)}
				<li class="need" data-need={need.key} out:slide={{ duration: reducedMotion() ? 0 : 220 }}>
					{#if done}
						<p class="done" role="status">
							<ThemeIcon role="check" class="size-4 text-success-foreground" />{done.text}
						</p>
					{:else}
						<div class="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
							{@render content(need)}
						</div>
					{/if}
				</li>
			{/each}
			{#if more.reviews > 0}
				{@render further('/review', m.today_reviews_more({ count: more.reviews }))}
			{/if}
			{#if more.waiting > 0}
				{@render further('/inbox/engagement', m.today_waiting_more({ count: more.waiting }))}
			{/if}
			{#if more.chats > 0}
				{@render further('/inbox/messages', m.today_chats_more({ count: more.chats }))}
			{/if}
			{#if more.failed > 0}
				{@render further('/publications?tab=failed', m.today_failed_more({ count: more.failed }))}
			{/if}
		</ul>
	{/if}
</section>

{#each sending as [id, reply] (id)}
	<ReplyWatch {workspaceId} jobId={reply.jobId} onsettled={(ok) => replySettled(id, ok)} />
{/each}

<style>
	.need + .need {
		border-top: 1px solid var(--border);
	}
	.done,
	.clear {
		display: flex;
		min-height: 3.5rem;
		align-items: center;
		gap: 0.625rem;
		font-size: 0.875rem;
	}
	.done {
		color: var(--muted-foreground);
	}
	.done > :global(svg),
	.clear > :global(svg) {
		animation: arrive 240ms cubic-bezier(0.16, 1, 0.3, 1);
	}
	@keyframes arrive {
		from {
			opacity: 0;
			scale: 0.6;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.done > :global(svg),
		.clear > :global(svg) {
			animation: none;
		}
	}
</style>
