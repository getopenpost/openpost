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
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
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
	let busy = $state(''),
		error = $state(''),
		notices = $state<string[]>([]),
		feedback = $state<Record<string, string>>({}),
		confirmOpen = $state(false);
	$effect(() => {
		void workspaceId;
		untrack(() => {
			removed = new Set();
			changedReviews = [];
			notices = [];
			error = '';
		});
	});

	const items = $derived.by(() => {
		const listed = (inbox.data?.items ?? []).filter((item) => !removed.has(item.id));
		const ids = new Set(listed.map((item) => item.id));
		return [...listed, ...changedReviews.filter((review) => !ids.has(review.id))];
	});
	const approvable = $derived(items.filter((item) => item.current && !changed.has(item.id)));
	const status = $derived(
		inbox.error instanceof OpenPostQueryError ? inbox.error.status : undefined
	);
	const duration = $derived(prefersReducedMotion.current ? 0 : 200);

	function sentLine(review: PublicationReview) {
		const date = new Intl.DateTimeFormat(getLocaleTag(), {
			dateStyle: 'medium',
			timeStyle: 'short'
		}).format(new Date(review.created_at));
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
		busy = review.id;
		error = '';
		try {
			const result = await client.PUT('/publications/{id}/reviews/{review_id}', {
				params: { path: { id: review.publication_id, review_id: review.id } },
				body: { expected_epoch: review.epoch, decision, feedback: text }
			});
			if (result.error) throw new Error(result.error.detail || m.review_failed());
			if (current()) removed = new Set([...removed, review.id]);
		} catch (cause) {
			if (current()) error = cause instanceof Error ? cause.message : m.review_failed();
		} finally {
			if (current()) busy = '';
		}
		await reconcile(workspace);
	}

	async function approveAll() {
		if (busy || approvable.length === 0) return;
		const current = scope(),
			workspace = workspaceId,
			targets = approvable;
		confirmOpen = false;
		busy = 'all';
		error = '';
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
			busy = '';
		}
		await reconcile(workspace);
	}
</script>

<svelte:head><title>{m.nav_review()}</title></svelte:head>

<PageContainer
	title={m.nav_review()}
	description={m.review_inbox_description()}
	themeIconRole="check"
	loading={!workspaceId || inbox.isPending}
	loadingLayout="list"
>
	{#snippet actions()}
		{#if approvable.length > 1}
			<Button onclick={() => (confirmOpen = true)} disabled={Boolean(busy)}
				>{m.review_approve_all()}</Button
			>
		{/if}
	{/snippet}
	<div class="grid w-full max-w-5xl gap-4">
		{#if error}<InlineNotice tone="error" message={error} />{/if}
		{#each notices as notice (notice)}<InlineNotice tone="info" message={notice} />{/each}
		{#if inbox.error}
			{#if status === 403}
				<EmptyState themeIconRole="lock" title={m.review_inbox_forbidden()} />
			{:else if status === 503}
				<EmptyState themeIconRole="lock" title={m.review_inbox_disabled()} />
			{:else}
				<InlineNotice
					tone="error"
					message={inbox.error instanceof Error
						? inbox.error.message
						: m.review_inbox_load_failed()}
				/>
				<div>
					<Button variant="outline" onclick={() => void inbox.refetch()}>{m.common_retry()}</Button>
				</div>
			{/if}
		{:else if items.length === 0}
			<EmptyState
				themeIconRole="check"
				title={m.review_inbox_empty_title()}
				description={m.review_inbox_empty_description()}
			/>
		{:else}
			<ul class="grid gap-4">
				{#each items as review (review.id)}
					{@const isChanged = changed.has(review.id) || !review.current}
					<!-- On wide screens the decision stays beside the preview while a long post scrolls. -->
					<li
						class="grid gap-4 rounded-lg border bg-card p-4 lg:grid-cols-[minmax(0,1fr)_18rem] lg:grid-rows-[auto_1fr] lg:gap-x-6"
						animate:flip={{ duration }}
						out:fade={{ duration }}
					>
						<div class="grid content-start gap-2 lg:col-start-2 lg:row-start-1">
							<p class="text-sm text-muted-foreground">
								{sentLine(review)}
							</p>
							{#if review.note}<p class="text-sm whitespace-pre-wrap">{review.note}</p>{/if}
							{#if isChanged}
								<InlineNotice tone="warning" message={m.review_changed_after_sent()} />
							{/if}
						</div>
						<div class="min-w-0 lg:col-start-1 lg:row-span-2 lg:row-start-1">
							<PublicationReviewPreview
								publication={review.snapshot}
								accounts={accounts.data ?? []}
							/>
						</div>
						{#if !isChanged}
							<div
								class="grid content-start gap-3 lg:sticky lg:top-4 lg:col-start-2 lg:row-start-2 lg:self-start"
							>
								<label class="grid gap-2 text-sm"
									>{m.review_feedback()}<Textarea
										value={feedback[review.id] ?? ''}
										oninput={(event) =>
											(feedback = { ...feedback, [review.id]: event.currentTarget.value })}
										maxlength={4000}
										disabled={Boolean(busy)}
									/></label
								>
								<div class="flex flex-wrap gap-2 lg:grid">
									<Button
										class="min-h-11 sm:min-h-9"
										onclick={() => void decide(review, 'approved')}
										disabled={Boolean(busy)}>{m.review_approve()}</Button
									><Button
										class="min-h-11 sm:min-h-9"
										variant="outline"
										onclick={() => void decide(review, 'changes_requested')}
										disabled={Boolean(busy) || !(feedback[review.id] ?? '').trim()}
										>{m.review_request_changes()}</Button
									>
								</div>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
			{#if inbox.data?.has_more}<p class="text-sm text-muted-foreground">
					{m.review_inbox_has_more()}
				</p>{/if}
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
			<Button onclick={() => void approveAll()} disabled={Boolean(busy)}
				>{m.review_approve_all()}</Button
			>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
