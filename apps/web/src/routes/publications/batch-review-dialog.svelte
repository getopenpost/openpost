<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { publicationReviewKeys, workspaceTeamQueryOptions } from '@openpost/query-catalog';
	import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { client } from '#lib/api/client.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { showToast } from '#lib/toast.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import ReviewAudience from '#lib/components/review-audience.svelte';
	import ReviewLinkReady from '#lib/components/review-link-ready.svelte';
	import { createReviewLink, reviewLinkExpiry, reviewLinksAllowed } from '#lib/review-links.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import {
		BATCH_REVIEW_LIMIT,
		batchReviewBlockingPost,
		batchReviewSendable,
		type BatchReviewPost,
		type BatchReviewAnswer
	} from './batch-review';
	import SectionLoading from '#lib/components/section-loading.svelte';

	let {
		workspaceId,
		posts,
		skipped = false,
		onRemove,
		onSent
	}: {
		workspaceId: string;
		/** Selected posts that can be sent for review, in selection order. */
		posts: BatchReviewPost[];
		/** True when the selection also held posts that cannot be sent. */
		skipped?: boolean;
		onRemove: (id: string) => void;
		onSent: () => void;
	} = $props();
	let open = $state(false),
		busy = $state(false),
		error = $state(''),
		blockedId = $state(''),
		reviewerId = $state(''),
		note = $state(''),
		chosen = $state<'person' | 'link'>(),
		days = $state(14),
		made = $state.raw<{ url: string; until: Date; posts: number }>();
	const team = createQuery(() => ({
		...workspaceTeamQueryOptions(workspaceSettingsQueryAPI, workspaceId),
		enabled: open
	}));
	const clients = $derived(
		(team.data?.members ?? []).filter(
			(member) => member.role === 'approver' && member.status === 'active'
		)
	);
	const reviewer = $derived(clients.find((member) => member.user_id === reviewerId));
	const linksAllowed = $derived(reviewLinksAllowed(workspaceCtx.savedSettings));
	const by = $derived(!linksAllowed ? 'person' : (chosen ?? (clients.length ? 'person' : 'link')));
	const canSend = $derived(
		batchReviewSendable(posts.length) &&
			(by === 'link' || (!team.isPending && !team.error && Boolean(reviewer)))
	);
	const overLimit = $derived(Math.max(0, posts.length - BATCH_REVIEW_LIMIT));
	const blockedPost = $derived(posts.find((post) => post.id === blockedId));
	$effect(() => {
		if (open && !reviewerId && clients.length === 1) reviewerId = clients[0].user_id;
	});
	let destroyed = false;
	onDestroy(() => {
		destroyed = true;
	});
	function scope() {
		const session = captureQueryMutationSession(),
			workspace = workspaceId;
		return () => !destroyed && workspace === workspaceId && queryMutationSessionIsCurrent(session);
	}
	function show() {
		error = '';
		blockedId = '';
		chosen = made = undefined;
		open = true;
	}
	async function send() {
		if (busy || !canSend) return;
		const batch = posts.map(({ id, revision }) => ({ id, expected_revision: revision })),
			ids = batch.map((post) => post.id),
			name = reviewer?.display_name || reviewer?.email || '',
			through = by,
			current = scope();
		busy = true;
		error = '';
		blockedId = '';
		try {
			let url = '';
			let result: BatchReviewAnswer;
			if (through === 'link') {
				const link = await createReviewLink(workspaceId, batch, note, days);
				({ url } = link);
				result = link;
			} else {
				const { error, response } = await client.POST('/publication-reviews', {
					body: { workspace_id: workspaceId, reviewer_id: reviewerId, note, publications: batch }
				});
				result = { error, status: response.status };
			}
			if (!current()) return;
			if (result.error) {
				const status = result.status,
					detail = result.error.detail ?? '';
				if (status === 409) blockedId = batchReviewBlockingPost(result.error, ids);
				if (status === 503) error = m.review_inbox_disabled();
				else if (blockedId) {
					const title = posts.find((post) => post.id === blockedId)?.label || blockedId;
					error = m.review_batch_blocked({
						title,
						reason: detail.replace(/^post \S+: /, '')
					});
				} else error = detail || m.review_failed();
				return;
			}
			ui.invalidatePublications(
				{ workspaceId, scopes: ['activity', 'calendar', 'drafts'] },
				{ immediate: true }
			);
			void queryClient.invalidateQueries({ queryKey: publicationReviewKeys.all(workspaceId) });
			note = '';
			if (url) {
				made = { url, until: reviewLinkExpiry(days), posts: ids.length };
				// The link stays on screen when the browser refuses the copy.
				await writeClipboardText(url).then(
					() => {
						if (current() && open) showToast(m.publication_link_copied(), 'success');
					},
					() => {}
				);
				return;
			}
			open = false;
			onSent();
			showToast(
				ids.length === 1
					? m.review_batch_sent_one({ client: name })
					: m.review_batch_sent({ count: ids.length, client: name }),
				'success'
			);
		} catch (cause) {
			if (current()) error = toUserMessage(cause, m.review_failed());
		} finally {
			if (current()) busy = false;
		}
	}
	function finish() {
		open = false;
		onSent();
	}
	function removePost(id: string) {
		if (id === blockedId) {
			blockedId = '';
			error = '';
		}
		if (posts.length === 1) open = false;
		onRemove(id);
	}
</script>

<Button variant="outline" size="sm" onclick={show} disabled={!posts.length}>
	{m.review_send()}
</Button>
<Dialog.Root
	bind:open={
		() => open,
		(next) => {
			open = next;
			// The selection is let go only once the new link has been seen.
			if (!next && made) onSent();
		}
	}
>
	<Dialog.Content
		class="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-lg"
		showCloseButton={!busy}
		escapeKeydownBehavior={busy ? 'ignore' : 'close'}
		interactOutsideBehavior={busy ? 'ignore' : 'close'}
	>
		<Dialog.Header>
			<Dialog.Title>{m.review_send()}</Dialog.Title>
			<Dialog.Description>
				{by === 'link' || made ? m.review_inbox_description() : m.review_batch_description()}
			</Dialog.Description>
		</Dialog.Header>
		{#if made}
			<ReviewLinkReady {...made} />
			<Dialog.Footer>
				<Button variant="outline" onclick={finish}>{m.common_done()}</Button>
			</Dialog.Footer>
		{:else}
			<form
				class="flex min-h-0 flex-col gap-4"
				onsubmit={(event) => {
					event.preventDefault();
					void send();
				}}
			>
				<div class="min-w-0 space-y-3 overflow-y-auto overscroll-contain">
					{#if team.isPending}
						<SectionLoading rows={2} />
					{:else}
						{#if team.error}<InlineNotice tone="error" message={m.review_failed()} />{/if}
						{#if clients.length || linksAllowed}
							<ReviewAudience
								{clients}
								{linksAllowed}
								posts={posts.length}
								bind:by={() => by, (value) => (chosen = value)}
								bind:reviewerId
								bind:days
								disabled={busy}
							/>
						{:else if !team.error}
							<p class="text-sm">{m.review_batch_no_clients()}</p>
							<Button variant="outline" href={resolveAppPath('/settings?tab=members')}>
								{m.review_batch_invite()}
							</Button>
						{/if}
					{/if}
					{#if skipped}<p class="text-sm text-muted-foreground">{m.review_batch_skipped()}</p>{/if}
					{#if overLimit}
						<InlineNotice
							tone="warning"
							message={m.review_batch_limit({ limit: BATCH_REVIEW_LIMIT, count: overLimit })}
						/>
					{/if}
					<ul class="divide-y border-y">
						{#each posts as post (post.id)}
							<li
								class={[
									'flex min-w-0 items-center gap-2',
									post.id === blockedId && 'bg-destructive/5'
								]}
							>
								<bdi class="min-w-0 flex-1 py-2 text-sm wrap-anywhere">{post.label || post.id}</bdi>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									class="shrink-0"
									aria-label={m.media_upload_remove({ name: post.label || post.id })}
									onclick={() => removePost(post.id)}
									disabled={busy}
								>
									<ThemeIcon role="close" class="size-4" />
								</Button>
							</li>
						{/each}
					</ul>
					{#if clients.length || linksAllowed}
						<label class="grid min-w-0 gap-1.5 text-sm font-medium">
							{m.review_note()}
							<Textarea
								bind:value={note}
								placeholder={m.common_optional()}
								maxlength={4000}
								disabled={busy}
							/>
						</label>
					{/if}
					{#if error}<InlineNotice tone="error" message={error} />{/if}
					{#if blockedPost}
						<Button
							type="button"
							variant="outline"
							onclick={() => removePost(blockedId)}
							disabled={busy}
						>
							{m.review_batch_remove_blocked()}
						</Button>
					{/if}
				</div>
				{#if clients.length || linksAllowed}
					<Dialog.Footer class="shrink-0">
						<Button type="button" variant="outline" onclick={() => (open = false)} disabled={busy}>
							{m.common_cancel()}
						</Button>
						<Button type="submit" disabled={busy || !canSend}>
							{busy
								? m.common_loading()
								: by === 'link'
									? m.common_copy_link()
									: posts.length === 1
										? m.review_batch_send_one()
										: m.review_batch_send({ count: posts.length })}
						</Button>
					</Dialog.Footer>
				{/if}
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
