<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		publicationReviewsQueryOptions,
		publicationReviewKeys,
		reviewLinksQueryOptions,
		workspaceTeamQueryOptions,
		workspaceAccountsQueryOptions,
		type Publication,
		type PublicationReview
	} from '@openpost/query-catalog';
	import { publicationReviewQueryAPI } from '#lib/query/publication-reviews.ts';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { client } from '#lib/api/client.ts';
	import { ApiProblem, toUserMessage } from '#lib/errors.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import { showToast } from '#lib/toast.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import InlineNotice from './inline-notice.svelte';
	import PublicationReviewPreview from './publication-review-preview.svelte';
	import ReviewAudience from './review-audience.svelte';
	import ReviewLinkReady from './review-link-ready.svelte';
	import ReviewLinkRow from './review-link-row.svelte';
	import {
		createReviewLink,
		resendReviewLink,
		reviewLinkExpiry,
		reviewLinksAllowed
	} from '#lib/review-links.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatDateTime } from '#lib/relative-time.ts';
	let {
		workspaceId,
		publicationId = '',
		reviewState = '',
		prepare,
		onChanged,
		openRequest = $bindable(false)
	}: {
		workspaceId: string;
		publicationId?: string;
		reviewState?: string;
		prepare?: () => Promise<Publication>;
		onChanged: (post: Publication) => void | Promise<void>;
		/** Set to true to open the review dialog; the control resets it once handled. */
		openRequest?: boolean;
	} = $props();
	let open = $state(false),
		busy = $state(false),
		error = $state(''),
		reviewerId = $state(''),
		note = $state(''),
		sendingAgain = $state(false),
		chosen = $state<'person' | 'link'>(),
		days = $state(14),
		newLink = $state(false),
		made = $state.raw<{ url: string; until: Date }>();
	let post = $state.raw<Publication>();
	const team = createQuery(() => workspaceTeamQueryOptions(workspaceSettingsQueryAPI, workspaceId));
	const accounts = createQuery(() => ({
		...workspaceAccountsQueryOptions(queryAPI, workspaceId),
		enabled: open
	}));
	const reviews = createQuery(() => ({
		...publicationReviewsQueryOptions(
			publicationReviewQueryAPI,
			workspaceId,
			post?.id ?? publicationId
		),
		enabled: open && Boolean(post?.id ?? publicationId)
	}));
	const clients = $derived(
		(team.data?.members ?? []).filter(
			(member) => member.role === 'approver' && member.status === 'active'
		)
	);
	const canEdit = $derived(
		Boolean(
			workspaceCtx.currentWorkspace?.id === workspaceId && workspaceCtx.currentWorkspace.can_edit
		)
	);
	$effect(() => {
		if (open && !reviewerId && clients.length === 1) reviewerId = clients[0].user_id;
	});
	const latest = $derived(reviews.data?.[0]);
	const linksAllowed = $derived(reviewLinksAllowed(workspaceCtx.savedSettings));
	const links = createQuery(() => ({
		...reviewLinksQueryOptions(publicationReviewQueryAPI, workspaceId, post?.id ?? publicationId),
		enabled: open && canEdit && Boolean(latest?.link_id)
	}));
	const openLink = $derived(links.data?.find((link) => link.status === 'open'));
	// A new version goes back to whoever saw the last one, unless someone else is chosen.
	const by = $derived(
		!linksAllowed ? 'person' : (chosen ?? (latest?.link_id || !clients.length ? 'link' : 'person'))
	);
	const sameLink = $derived(by === 'link' && !newLink ? openLink : undefined);
	const canDecide = $derived(
		latest?.current &&
			!latest.decision &&
			latest.reviewer_id === $auth.user?.id &&
			post?.review_state === 'pending'
	);
	const earlier = $derived((reviews.data ?? []).slice(1));
	const reviewPath = $derived(
		resolveAppPath(`/review?workspace_id=${encodeURIComponent(workspaceId)}`)
	);
	const canSend = $derived(
		canEdit &&
			Boolean(workspaceCtx.currentWorkspace?.client_reviews_enabled) &&
			post?.status === 'draft'
	);
	// An answer that still stands needs no new request, so the form waits to be asked for.
	const settled = $derived(post?.review_state === 'pending' || post?.review_state === 'approved');
	const showForm = $derived(canSend && (!settled || sendingAgain));
	const reviewer = $derived(clients.find((member) => member.user_id === reviewerId));
	/** An open request carries a zero `decided_at`, so the decision says which date is real. */
	function answeredAt(review: PublicationReview) {
		const date = review.decision && review.decided_at ? review.decided_at : review.created_at;
		return formatDateTime(date);
	}
	function clientName(id: string) {
		if (id === $auth.user?.id && $auth.user.display_name) return $auth.user.display_name;
		const member = (team.data?.members ?? []).find((item) => item.user_id === id);
		return member?.display_name || member?.email || m.review_client_fallback();
	}
	function headline(review: PublicationReview, state: string) {
		if (review.link_id) {
			const name = review.decided_by_name || m.review_client_fallback();
			if (state === 'approved') return m.review_link_approved({ name });
			if (state === 'changes_requested') return m.review_link_asked({ name });
			return state === 'needs_review' ? m.review_link_outdated() : m.review_link_waiting();
		}
		const name = clientName(review.reviewer_id);
		if (state === 'approved') return m.review_who_approved({ name });
		if (state === 'changes_requested') return m.review_who_asked({ name });
		if (state === 'needs_review') return m.review_who_outdated({ name });
		return m.review_who_pending({ name });
	}
	function nextStep(state: string) {
		if (state === 'pending')
			return latest?.link_id ? m.review_link_next() : m.review_next_pending();
		if (state === 'approved' && post?.status === 'draft') return m.review_next_approved();
		return state === 'needs_review' && canSend ? m.review_next_outdated() : '';
	}
	let destroyed = false;
	let preparation: AbortController | undefined;
	onDestroy(() => {
		destroyed = true;
		preparation?.abort();
	});
	function scope() {
		const session = captureQueryMutationSession(),
			workspace = workspaceId,
			id = publicationId;
		return () =>
			!destroyed &&
			workspace === workspaceId &&
			(!id || id === publicationId) &&
			queryMutationSessionIsCurrent(session);
	}
	async function show() {
		preparation?.abort();
		const controller = new AbortController();
		preparation = controller;
		const current = scope();
		busy = true;
		post = undefined;
		error = '';
		sendingAgain = newLink = false;
		chosen = made = undefined;
		open = true;
		try {
			const next = prepare
				? await prepare()
				: await queryAPI.getPublication(workspaceId, publicationId, controller.signal);
			if (!controller.signal.aborted && current()) post = next;
		} catch (cause) {
			if (!controller.signal.aborted && current()) error = toUserMessage(cause, m.review_failed());
		} finally {
			if (preparation === controller) {
				preparation = undefined;
				busy = false;
			}
		}
	}
	async function reconcile(id: string, current: () => boolean) {
		if (!current()) return;
		const next = await queryAPI.getPublication(workspaceId, id, new AbortController().signal);
		if (!current()) return;
		post = next;
		await onChanged(next);
		if (!current()) return;
		ui.invalidatePublications(
			{ workspaceId, scopes: ['activity', 'calendar', 'drafts'] },
			{ immediate: true }
		);
		await queryClient.invalidateQueries({ queryKey: publicationReviewKeys.all(workspaceId) });
	}
	/** Sends the post and says what went wrong, or returns the new link's address. */
	async function deliver(target: Publication) {
		const posts = [{ id: target.id, expected_revision: target.revision }];
		if (by === 'person') {
			const result = await client.POST('/publications/{id}/reviews', {
				params: { path: { id: target.id } },
				body: { expected_revision: target.revision, reviewer_id: reviewerId, note }
			});
			return { error: result.error, status: result.response.status, url: '' };
		}
		if (sameLink)
			return { ...(await resendReviewLink(workspaceId, sameLink.id, posts, note)), url: '' };
		return createReviewLink(workspaceId, posts, note, days);
	}
	async function send() {
		if (!post || busy || (by === 'person' && !reviewerId)) return;
		const target = post,
			current = scope();
		busy = true;
		error = '';
		try {
			const result = await deliver(target);
			if (!current()) return;
			if (result.error) throw new ApiProblem(result.status, result.error.detail ?? '');
			if (result.url) {
				made = { url: result.url, until: reviewLinkExpiry(days) };
				// The link stays on screen when the browser refuses the copy.
				await writeClipboardText(made.url).then(
					() => showToast(m.publication_link_copied(), 'success'),
					() => {}
				);
			}
			await reconcile(target.id, current);
			if (current()) {
				note = '';
				sendingAgain = newLink = false;
			}
		} catch (cause) {
			if (current()) error = toUserMessage(cause, m.review_failed());
		} finally {
			if (current()) busy = false;
		}
	}
	async function copyLink() {
		try {
			await writeClipboardText(new URL(reviewPath, window.location.origin).href);
			showToast(m.publication_link_copied(), 'success');
		} catch {
			error = m.review_copy_failed();
		}
	}
	$effect(() => {
		if (!openRequest) return;
		openRequest = false;
		void show();
	});
	function stateLabel(state: string) {
		return state === 'approved'
			? m.review_approved()
			: state === 'pending'
				? m.review_pending()
				: state === 'changes_requested'
					? m.review_changes_requested()
					: m.review_needs_review();
	}
</script>

{#if reviewState || (canEdit && workspaceCtx.currentWorkspace?.client_reviews_enabled && (clients.length || linksAllowed))}
	<Button type="button" variant="outline" size="sm" onclick={() => void show()}>
		{reviewState ? stateLabel(reviewState) : m.review_send()}
	</Button>
{/if}
<Dialog.Root
	bind:open
	onOpenChange={(next) => {
		if (!next) preparation?.abort();
	}}
>
	<Dialog.Content mobileLayout="sheet" class="flex flex-col gap-5 overflow-y-auto sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.common_client_review()}</Dialog.Title>
			{#if showForm}
				<Dialog.Description>{m.review_inbox_description()}</Dialog.Description>
			{/if}
		</Dialog.Header>
		{#if error || reviews.error}
			<InlineNotice tone="error" message={error || m.review_failed()}>
				{#snippet actions()}
					<Button
						variant="ghost"
						size="sm"
						onclick={() => {
							void show();
							void reviews.refetch();
						}}
						disabled={busy}
					>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if !post || (reviews.isPending && post.review_state)}
			{#if !error}
				<!-- The height of what follows, so the dialog opens at its final size. -->
				<div class="grid gap-4" role="status">
					<span class="sr-only">{m.common_loading()}</span>
					{#if reviewState}<Skeleton class="h-32" />{/if}
					{#if !reviewState || reviewState === 'changes_requested'}
						<Skeleton class="h-10" />
						<Skeleton class="h-44" />
						<Skeleton class="ms-auto h-9 w-36" />
					{/if}
				</div>
			{/if}
		{:else}
			{#if latest && post.review_state}
				{@const next = nextStep(post.review_state)}
				<div class="grid gap-3">
					<div class="grid gap-0.5" role="status">
						<p class="font-medium wrap-anywhere">{headline(latest, post.review_state)}</p>
						<p class="text-xs text-muted-foreground">
							{answeredAt(latest)}
						</p>
					</div>
					{#if latest.feedback && post.review_state !== 'pending'}
						<blockquote
							dir="auto"
							class="max-h-40 overflow-y-auto border-s-2 border-primary ps-3 text-sm wrap-anywhere whitespace-pre-wrap"
						>
							{latest.feedback}
						</blockquote>
					{/if}
					{#if made}
						<ReviewLinkReady {...made} posts={1} />
					{:else}
						{#if next}<p class="text-sm text-muted-foreground">{next}</p>{/if}
						{#if !showForm && openLink && latest.link_id === openLink.id}
							<ReviewLinkRow {workspaceId} link={openLink} showPosts={false} />
						{/if}
					{/if}
				</div>
			{/if}
			{#if showForm}
				<form
					class="grid gap-4"
					onsubmit={(event) => {
						event.preventDefault();
						void send();
					}}
				>
					{#if clients.length || linksAllowed}
						<ReviewAudience
							{clients}
							{linksAllowed}
							posts={1}
							existing={sameLink}
							bind:by={() => by, (value) => (chosen = value)}
							bind:reviewerId
							bind:days
							disabled={busy}
							onNewLink={() => (newLink = true)}
						/>
					{:else if !team.isPending}
						<p class="text-sm">{m.review_batch_no_clients()}</p>
					{/if}
					<label class="grid gap-1.5 text-sm font-medium">
						{m.review_note()}
						<Textarea
							bind:value={note}
							class="max-h-40 font-normal"
							dir="auto"
							placeholder={m.common_optional()}
							maxlength={4000}
							disabled={busy}
						/>
					</label>
					<Dialog.Footer>
						<Button type="button" variant="outline" disabled={busy} onclick={() => (open = false)}>
							{m.common_cancel()}
						</Button>
						<Button type="submit" disabled={busy || (by === 'person' && !reviewer)}>
							{by === 'link' && !sameLink ? m.common_copy_link() : m.review_send()}
						</Button>
					</Dialog.Footer>
				</form>
			{:else if canEdit && post.status === 'scheduled'}
				<p class="text-sm text-muted-foreground">{m.review_cancel_schedule()}</p>
			{/if}
			{#if !showForm && (canDecide || (canSend && settled))}
				<Dialog.Footer>
					{#if canDecide}
						<Button href={reviewPath}>{m.review_answer_now()}</Button>
					{:else}
						<Button variant="outline" onclick={() => (sendingAgain = true)} disabled={busy}>
							{m.review_send_again()}
						</Button>
						{#if post.review_state === 'pending' && !latest?.link_id}
							<Button onclick={() => void copyLink()}>{m.common_copy_link()}</Button>
						{/if}
					{/if}
				</Dialog.Footer>
			{/if}
			{#if earlier.length > 0}
				<Disclosure summary={m.review_history()}>
					<ul class="mt-2 grid gap-3">
						{#each earlier as review (review.id)}
							<li class="grid min-w-0 gap-1 border-t pt-3 text-sm">
								<p class="wrap-anywhere">
									{headline(review, review.decision || 'needs_review')}
								</p>
								<p class="text-xs text-muted-foreground">
									{answeredAt(review)}
								</p>
								{#if review.feedback}
									<p dir="auto" class="wrap-anywhere whitespace-pre-wrap">{review.feedback}</p>
								{/if}
								<Disclosure summary={m.review_submitted_version()}>
									<PublicationReviewPreview
										publication={review.snapshot}
										accounts={accounts.data ?? []}
									/>
								</Disclosure>
							</li>
						{/each}
					</ul>
				</Disclosure>
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>
