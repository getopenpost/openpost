<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		OpenPostQueryError,
		publicationReviewInboxQueryOptions,
		publicationReviewKeys,
		reviewLinksQueryOptions,
		workspaceAccountsQueryOptions,
		type PublicationReview
	} from '@openpost/query-catalog';
	import { publicationReviewQueryAPI } from '#lib/query/publication-reviews.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { client } from '#lib/api/client.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { isConfinedApprover } from '#lib/app-navigation.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PublicationReviewPreview from '#lib/components/publication-review-preview.svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import ReviewLinkRow from '#lib/components/review-link-row.svelte';
	import ReviewDecision from './review-decision.svelte';
	import { approveReviews, reviewsByDate, type ReviewAnswer } from './review-inbox.ts';
	import { formatDateTime } from '#lib/relative-time.ts';

	// A notification link names its Workspace; select it through the context owner first.
	const requestedWorkspaceID = $derived(page.url.searchParams.get('workspace_id') ?? '');
	let handledLink = $state('');
	const linkPending = $derived(
		Boolean(requestedWorkspaceID) &&
			handledLink !== page.url.href &&
			workspaceCtx.currentWorkspace?.id !== requestedWorkspaceID
	);
	$effect(() => {
		const href = page.url.href,
			targetID = requestedWorkspaceID,
			workspaces = workspaceCtx.workspaces;
		if (!targetID || handledLink === href || workspaceCtx.loading || workspaces.length === 0)
			return;
		untrack(() => {
			handledLink = href;
			const target = workspaces.find((workspace) => workspace.id === targetID);
			if (target && workspaceCtx.currentWorkspace?.id !== targetID)
				void workspaceCtx.setWorkspace(target, () => page.url.href === href);
		});
	});
	const workspaceId = $derived(linkPending ? '' : (workspaceCtx.currentWorkspace?.id ?? ''));

	const inbox = createQuery(() =>
		publicationReviewInboxQueryOptions(publicationReviewQueryAPI, workspaceId)
	);
	// A confined client cannot read the workspace's accounts.
	const confined = $derived(isConfinedApprover(workspaceCtx.currentWorkspace));
	const accounts = createQuery(() => ({
		...workspaceAccountsQueryOptions(queryAPI, workspaceId),
		enabled: Boolean(workspaceId) && !confined
	}));

	// The team's side of review: links that let someone approve without an account.
	const canSendLinks = $derived(
		Boolean(workspaceId) && Boolean(workspaceCtx.currentWorkspace?.can_edit)
	);
	const links = createQuery(() => ({
		...reviewLinksQueryOptions(publicationReviewQueryAPI, workspaceId),
		enabled: canSendLinks
	}));

	// Answered posts leave the next read. They stay here, in place, so the client sees what
	// they said and nothing moves under their thumb.
	let answered = $state.raw<{ review: PublicationReview; answer: ReviewAnswer }[]>([]);
	const answers = $derived(new Map(answered.map((item) => [item.review.id, item.answer])));
	let removed = $state(new Set<string>());
	// Posts that changed after they were sent leave the next read, so the inbox keeps
	// them here to show the client which ones were skipped and why.
	let changedReviews = $state<PublicationReview[]>([]);
	const changed = $derived(new Set(changedReviews.map((review) => review.id)));
	let decisionError = $state<{ id: string; message: string }>();
	let busy = $state(false),
		notices = $state<string[]>([]),
		confirmOpen = $state(false);
	$effect(() => {
		void workspaceId;
		untrack(() => {
			answered = [];
			removed = new Set();
			changedReviews = [];
			notices = [];
			decisionError = undefined;
		});
	});

	const items = $derived.by(() => {
		const listed = (inbox.data?.items ?? []).filter((item) => !removed.has(item.id));
		// A post sent again replaces the version answered or skipped earlier.
		const posts = new Set(listed.map((item) => item.publication_id));
		const kept = [...answered.map((item) => item.review), ...changedReviews];
		return reviewsByDate([
			...listed,
			...kept.filter((review) => !posts.has(review.publication_id))
		]);
	});
	const approvable = $derived(items.filter(canApprove));
	const doneCount = $derived(items.filter((review) => answers.has(review.id)).length);
	// Posts that changed after they were sent wait for the author, not for the client.
	const total = $derived(doneCount + approvable.length);
	const allDone = $derived(doneCount > 0 && doneCount === total && !inbox.data?.has_more);
	const doneLine = $derived.by(() => {
		const names = new Set(answered.map((item) => item.review.requested_by_name));
		const [name] = names;
		return names.size === 1 && name ? m.review_done_named({ name }) : m.review_done();
	});
	const sharedRequest = $derived.by(() => {
		const first = items[0];
		if (items.length < 2 || !first?.note) return;
		const sent = sentLine(first);
		const matches = items.every(
			(item) =>
				item.requested_by === first.requested_by &&
				item.note === first.note &&
				sentLine(item) === sent
		);
		return matches ? first : undefined;
	});
	const status = $derived(
		inbox.error instanceof OpenPostQueryError ? inbox.error.status : undefined
	);

	function canApprove(review: PublicationReview) {
		return review.current && !changed.has(review.id) && !answers.has(review.id);
	}

	function sentLine(review: PublicationReview) {
		const date = formatDateTime(review.created_at);
		const name = review.requested_by_name;
		return name ? m.review_inbox_sent_by({ name, date }) : m.review_inbox_sent_at({ date });
	}

	function scope() {
		const session = captureQueryMutationSession(),
			workspace = workspaceId;
		return () => workspace === workspaceId && queryMutationSessionIsCurrent(session);
	}

	async function reconcile(workspace: string) {
		ui.invalidatePublications(
			{ workspaceId: workspace, scopes: ['activity', 'calendar', 'drafts'] },
			{ immediate: true }
		);
		await queryClient.invalidateQueries({ queryKey: publicationReviewKeys.all(workspace) });
	}

	async function decide(
		review: PublicationReview,
		decision: ReviewAnswer['decision'],
		feedback: string
	) {
		if (busy) return;
		const current = scope(),
			workspace = workspaceId;
		busy = true;
		decisionError = undefined;
		try {
			const result = await client.PUT('/publications/{id}/reviews/{review_id}', {
				params: { path: { id: review.publication_id, review_id: review.id } },
				body: { expected_epoch: review.epoch, decision, feedback }
			});
			if (result.error) throw new Error(result.error.detail || m.review_failed());
			if (current())
				answered = [...answered, { review, answer: { decision, feedback: feedback.trim() } }];
		} catch (cause) {
			if (current())
				decisionError = {
					id: review.id,
					message: cause instanceof Error ? cause.message : m.review_failed()
				};
		} finally {
			if (current()) busy = false;
		}
		await reconcile(workspace);
	}

	async function approveAll() {
		if (busy || approvable.length === 0) return;
		const current = scope(),
			workspace = workspaceId,
			targets = approvable;
		confirmOpen = false;
		busy = true;
		decisionError = undefined;
		notices = [];
		const summary = await approveReviews(targets, async (chunk) => {
			const result = await client.POST('/publication-reviews/approvals', {
				body: { workspace_id: workspace, items: chunk }
			});
			if (result.error) throw new Error(result.error.detail || m.review_failed());
			return result.data?.results ?? [];
		});
		if (current()) {
			answered = [
				...answered,
				...targets
					.filter((review) => summary.approved.has(review.id))
					.map((review) => ({ review, answer: { decision: 'approved' as const, feedback: '' } }))
			];
			removed = new Set([...removed, ...summary.removed]);
			changedReviews = [
				...changedReviews,
				...targets.filter((review) => summary.changed.has(review.id) && !changed.has(review.id))
			];
			notices = [
				summary.alreadyDecided
					? m.review_inbox_already_decided({ count: summary.alreadyDecided })
					: '',
				summary.unavailable ? m.review_inbox_unavailable({ count: summary.unavailable }) : '',
				summary.failed ? m.review_inbox_failed_items({ count: summary.failed }) : ''
			].filter(Boolean);
			busy = false;
		}
		await reconcile(workspace);
	}
</script>

<svelte:head>
	<title>{m.nav_review()} · {appBranding.title(m.common_openpost())}</title>
</svelte:head>

{#snippet requestDetails(review: PublicationReview)}
	<div class="grid min-w-0 gap-1 wrap-anywhere">
		<h2 class="text-xs text-muted-foreground">{sentLine(review)}</h2>
		{#if review.note}<p dir="auto" class="text-sm whitespace-pre-wrap">{review.note}</p>{/if}
	</div>
{/snippet}

{#snippet progress()}
	<div class="sticky top-0 z-10 bg-background py-3">
		<p
			class={['text-sm tabular-nums', allDone ? 'font-medium' : 'text-muted-foreground']}
			role="status"
		>
			{allDone ? doneLine : m.review_progress({ done: doneCount, total })}
		</p>
		<div class="mt-2 h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
			<div
				class="h-full rounded-full bg-primary transition-[width] duration-200 ease-out motion-reduce:transition-none"
				style:width={`${(doneCount / total) * 100}%`}
			></div>
		</div>
	</div>
{/snippet}

{#snippet reviewList()}
	{#if sharedRequest}
		<div id="review-request" class="border-s-2 ps-3">
			{@render requestDetails(sharedRequest)}
		</div>
	{/if}
	<ItemList
		class="min-w-0 divide-y"
		aria-describedby={sharedRequest ? 'review-request' : undefined}
	>
		{#each items as review (review.id)}
			{@const answer = answers.get(review.id)}
			{@const canDecide = canApprove(review)}
			<li
				class="grid min-w-0 gap-4 py-7 wrap-anywhere first:pt-3 @3xl:grid-cols-[minmax(0,37.5rem)_18rem] @3xl:gap-x-10"
			>
				<div class="min-w-0">
					<PublicationReviewPreview publication={review.snapshot} accounts={accounts.data ?? []} />
				</div>
				<div class="grid min-w-0 content-start gap-3 @3xl:sticky @3xl:top-20 @3xl:self-start">
					{#if !sharedRequest}{@render requestDetails(review)}{/if}
					{#if canDecide || answer}
						<ReviewDecision
							{review}
							{answer}
							error={decisionError?.id === review.id ? decisionError.message : undefined}
							disabled={busy}
							onDecide={(decision, feedback) => void decide(review, decision, feedback)}
						/>
					{:else}
						<InlineNotice tone="warning" message={m.review_changed_after_sent()} />
					{/if}
				</div>
			</li>
		{/each}
	</ItemList>
	{#if inbox.data?.has_more}
		<p class="text-sm text-muted-foreground">{m.review_inbox_has_more()}</p>
	{/if}
{/snippet}

<PageContainer
	title={m.nav_review()}
	headerActionLayout="inline"
	loading={!workspaceId || inbox.isPending}
	loadingLayout="list"
>
	{#snippet actions()}
		{#if !inbox.error && approvable.length > 1}
			<Button variant="outline" onclick={() => (confirmOpen = true)} disabled={busy}
				>{m.review_approve_all()}</Button
			>
		{/if}
	{/snippet}
	<div class="grid w-full max-w-[58rem] gap-3">
		{#if !inbox.error && items.length}
			<p class="-mt-2 text-sm text-muted-foreground">{m.review_inbox_description()}</p>
		{/if}
		{#if decisionError && (inbox.error || !approvable.some((review) => review.id === decisionError?.id))}
			<InlineNotice tone="error" message={decisionError.message} />
		{/if}
		{#each notices as notice (notice)}<InlineNotice tone="info" message={notice} />{/each}
		{#if status === 403 && canSendLinks}
			<!-- An editor sends reviews and answers none, so the links below are the page. -->
		{:else if status === 403}
			<EmptyState themeIconRole="lock" title={m.review_inbox_forbidden()} />
		{:else if status === 503}
			<EmptyState themeIconRole="lock" title={m.review_inbox_disabled()} />
		{:else if inbox.error}
			<InlineNotice
				tone="error"
				message={inbox.error instanceof Error ? inbox.error.message : m.review_inbox_load_failed()}
			/>
			<div>
				<Button variant="outline" onclick={() => void inbox.refetch()}>{m.common_retry()}</Button>
			</div>
		{:else if items.length === 0 && !(canSendLinks && links.data?.length)}
			<EmptyState
				themeIconRole="check"
				title={m.review_inbox_empty_title()}
				description={m.review_inbox_empty_description()}
			/>
		{:else if items.length}
			{#if total > 1 || allDone}{@render progress()}{/if}
			{@render reviewList()}
		{/if}
		{#if canSendLinks && (links.data?.length || links.error || status === 403)}
			<section id="review-links" class="grid min-w-0 gap-3" aria-labelledby="review-links-title">
				<h2 id="review-links-title" class="text-base font-semibold">{m.review_links_title()}</h2>
				{#if links.error}
					<InlineNotice tone="error" message={m.review_links_load_failed()} />
				{:else if links.data?.length}
					<ItemList>
						{#each links.data as link (link.id)}
							<ItemRow>
								{#snippet title()}
									<div class="w-full min-w-0 font-normal">
										<ReviewLinkRow {workspaceId} {link} />
									</div>
								{/snippet}
							</ItemRow>
						{/each}
					</ItemList>
				{:else if !links.isPending}
					<p class="text-sm text-muted-foreground">{m.review_links_empty()}</p>
				{/if}
			</section>
		{/if}
	</div>
</PageContainer>

<Dialog.Root bind:open={confirmOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.review_approve_all()}</Dialog.Title>
			<Dialog.Description
				>{m.review_approve_all_confirm({ count: approvable.length })}</Dialog.Description
			>
		</Dialog.Header>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (confirmOpen = false)}>{m.common_cancel()}</Button>
			<Button onclick={() => void approveAll()} disabled={busy}>{m.review_approve_all()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
