<script lang="ts">
	import { untrack } from 'svelte';
	import { flip } from 'svelte/animate';
	import { fade } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		OpenPostQueryError,
		publicationReviewInboxQueryOptions,
		publicationReviewKeys,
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
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { approveReviews } from './review-inbox.ts';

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

	// Local outcomes stay visible until the next read confirms them.
	let removed = $state(new Set<string>());
	// Posts that changed after they were sent leave the next read, so the inbox keeps
	// them here to show the client which ones were skipped and why.
	let changedReviews = $state<PublicationReview[]>([]);
	const changed = $derived(new Set(changedReviews.map((review) => review.id)));
	let decisionError = $state<{ id: string; message: string }>();
	let busy = $state(false),
		notices = $state<string[]>([]),
		confirmOpen = $state(false);
	const feedback = $state<Record<string, string>>({});
	$effect(() => {
		void workspaceId;
		untrack(() => {
			removed = new Set();
			changedReviews = [];
			notices = [];
			decisionError = undefined;
		});
	});

	const items = $derived.by(() => {
		const listed = (inbox.data?.items ?? []).filter((item) => !removed.has(item.id));
		const ids = new Set(listed.map((item) => item.id));
		return [...listed, ...changedReviews.filter((review) => !ids.has(review.id))];
	});
	const approvable = $derived(items.filter(canApprove));
	const sentDate = $derived(
		new Intl.DateTimeFormat(getLocaleTag(), { dateStyle: 'medium', timeStyle: 'short' })
	);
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
	const duration = $derived(prefersReducedMotion.current ? 0 : 200);

	function canApprove(review: PublicationReview) {
		return review.current && !changed.has(review.id);
	}

	function sentLine(review: PublicationReview) {
		const date = sentDate.format(new Date(review.created_at));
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

	async function decide(review: PublicationReview, decision: 'approved' | 'changes_requested') {
		if (busy) return;
		const text = feedback[review.id] ?? '';
		if (decision === 'changes_requested' && !text.trim()) return;
		const current = scope(),
			workspace = workspaceId;
		busy = true;
		decisionError = undefined;
		try {
			const result = await client.PUT('/publications/{id}/reviews/{review_id}', {
				params: { path: { id: review.publication_id, review_id: review.id } },
				body: { expected_epoch: review.epoch, decision, feedback: text }
			});
			if (result.error) throw new Error(result.error.detail || m.review_failed());
			if (current()) removed = new Set([...removed, review.id]);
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

<svelte:head><title>{m.nav_review()}</title></svelte:head>

{#snippet requestDetails(review: PublicationReview)}
	<div class="grid min-w-0 gap-1 wrap-anywhere">
		<h2 class="text-xs text-muted-foreground">{sentLine(review)}</h2>
		{#if review.note}<p dir="auto" class="text-sm whitespace-pre-wrap">{review.note}</p>{/if}
	</div>
{/snippet}

{#snippet reviewList()}
	{#if sharedRequest}
		<div id="review-request" class="border-s-2 ps-3">
			{@render requestDetails(sharedRequest)}
		</div>
	{/if}
	<ul class="grid min-w-0 gap-3" aria-describedby={sharedRequest ? 'review-request' : undefined}>
		{#each items as review (review.id)}
			{@const canDecide = canApprove(review)}
			<li
				class="grid min-w-0 gap-3 rounded-lg border bg-card p-3 wrap-anywhere @sm:p-4 @3xl:grid-cols-[minmax(0,1fr)_20rem] @3xl:grid-rows-[auto_1fr] @3xl:gap-x-6"
				animate:flip={{ duration }}
				out:fade={{ duration }}
			>
				{#if !sharedRequest || !canDecide}
					<div class="grid min-w-0 content-start gap-2 @3xl:col-start-2 @3xl:row-start-1">
						{#if !sharedRequest}{@render requestDetails(review)}{/if}
						{#if !canDecide}
							<InlineNotice tone="warning" message={m.review_changed_after_sent()} />
						{/if}
					</div>
				{/if}
				<div class="min-w-0 @3xl:col-start-1 @3xl:row-span-2 @3xl:row-start-1">
					<PublicationReviewPreview publication={review.snapshot} accounts={accounts.data ?? []} />
				</div>
				{#if canDecide}
					<fieldset
						aria-label={review.snapshot.title || undefined}
						class={[
							'grid min-w-0 content-start gap-2 @3xl:sticky @3xl:top-4 @3xl:col-start-2 @3xl:self-start',
							sharedRequest && '@3xl:row-span-2'
						]}
					>
						<label class="grid gap-1.5 text-sm font-medium">
							{m.review_feedback()}
							<Textarea
								class="max-h-44 min-h-11 font-normal @3xl:min-h-20"
								rows={1}
								placeholder={m.feedback_idea_placeholder()}
								bind:value={feedback[review.id]}
								maxlength={4000}
								disabled={busy}
							/>
						</label>
						{#if decisionError?.id === review.id}
							<InlineNotice tone="error" message={decisionError.message} />
						{/if}
						<div class="grid grid-cols-[1fr_1.4fr] gap-2 @[20rem]:grid-cols-[1.25fr_1fr]">
							<Button
								class="min-h-11 px-1.5 py-1 md:min-h-9"
								multiline
								variant="outline"
								aria-label={m.review_approve()}
								onclick={() => void decide(review, 'approved')}
								disabled={busy}
							>
								<ThemeIcon role="check" class="hidden size-4 text-primary @3xl:block" />
								<span class="@[20rem]:hidden">{m.cli_authorize_approve()}</span>
								<span class="hidden @[20rem]:inline">{m.review_approve()}</span>
							</Button>
							<Button
								class="min-h-11 px-1.5 py-1 md:min-h-9"
								multiline
								variant="outline"
								onclick={() => void decide(review, 'changes_requested')}
								disabled={busy || !feedback[review.id]?.trim()}
							>
								{m.review_request_changes()}
							</Button>
						</div>
					</fieldset>
				{/if}
			</li>
		{/each}
	</ul>
	{#if inbox.data?.has_more}
		<p class="text-sm text-muted-foreground">{m.review_inbox_has_more()}</p>
	{/if}
{/snippet}

<PageContainer
	title={m.nav_review()}
	headerActionLayout="inline"
	themeIconRole="check"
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
	<div class="grid w-full max-w-5xl gap-3">
		{#if !inbox.error && approvable.length}
			<p class="-mt-2 text-sm text-muted-foreground">{m.review_inbox_description()}</p>
		{/if}
		{#if decisionError && (inbox.error || !approvable.some((review) => review.id === decisionError?.id))}
			<InlineNotice tone="error" message={decisionError.message} />
		{/if}
		{#each notices as notice (notice)}<InlineNotice tone="info" message={notice} />{/each}
		{#if status === 403}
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
		{:else if items.length === 0}
			<EmptyState
				themeIconRole="check"
				title={m.review_inbox_empty_title()}
				description={m.review_inbox_empty_description()}
			/>
		{:else}
			{@render reviewList()}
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
