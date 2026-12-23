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
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { showToast } from '#lib/toast.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import AppSelect from '#lib/components/app-select.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import {
		BATCH_REVIEW_LIMIT,
		batchReviewBlockingPost,
		batchReviewSendable,
		type BatchReviewPost
	} from './batch-review';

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
		note = $state('');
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
		open = true;
	}
	async function send() {
		if (busy || team.error || !reviewer || !batchReviewSendable(posts.length)) return;
		const batch = posts.map(({ id, revision }) => ({ id, expected_revision: revision })),
			ids = batch.map((post) => post.id),
			name = reviewer.display_name || reviewer.email,
			current = scope();
		busy = true;
		error = '';
		blockedId = '';
		try {
			const result = await client.POST('/publication-reviews', {
				body: {
					workspace_id: workspaceId,
					reviewer_id: reviewer.user_id,
					note,
					publications: batch
				}
			});
			if (!current()) return;
			if (result.error) {
				const status = result.response.status,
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
			for (const id of ids)
				void queryClient.invalidateQueries({
					queryKey: publicationReviewKeys.list(workspaceId, id)
				});
			open = false;
			note = '';
			onSent();
			showToast(
				ids.length === 1
					? m.review_batch_sent_one({ client: name })
					: m.review_batch_sent({ count: ids.length, client: name }),
				'success'
			);
		} catch (cause) {
			if (current()) error = cause instanceof Error ? cause.message : m.review_failed();
		} finally {
			if (current()) busy = false;
		}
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

<Button variant="outline" size="sm" onclick={show} disabled={!posts.length}
	>{m.review_send()}</Button
>
<Dialog.Root bind:open>
	<Dialog.Content
		class="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-lg"
		showCloseButton={!busy}
		escapeKeydownBehavior={busy ? 'ignore' : 'close'}
		interactOutsideBehavior={busy ? 'ignore' : 'close'}
	>
		<Dialog.Header>
			<Dialog.Title>{m.review_send()}</Dialog.Title>
			<Dialog.Description>{m.review_batch_description()}</Dialog.Description>
		</Dialog.Header>
		<form
			class="flex min-h-0 flex-col gap-4"
			onsubmit={(event) => {
				event.preventDefault();
				void send();
			}}
		>
			<div class="min-w-0 space-y-3 overflow-y-auto overscroll-contain">
				{#if team.isPending}
					<p role="status" class="text-sm">{m.common_loading()}</p>
				{:else if team.error}
					<InlineNotice tone="error" message={m.review_failed()} />
				{:else if !clients.length}
					<p class="text-sm">{m.review_batch_no_clients()}</p>
					<Button variant="outline" href={resolveAppPath('/settings?tab=members')}
						>{m.review_batch_invite()}</Button
					>
				{:else if clients.length === 1 && reviewer}
					<div class="grid min-w-0 text-sm">
						{#if reviewer.display_name}<bdi class="font-medium wrap-anywhere"
								>{reviewer.display_name}</bdi
							>{/if}
						<bdi class="wrap-anywhere text-muted-foreground">{reviewer.email}</bdi>
					</div>
				{:else}
					<AppSelect
						value={reviewerId}
						options={clients.map((member) => ({
							value: member.user_id,
							label: member.display_name ? `${member.display_name} · ${member.email}` : member.email
						}))}
						onValueChange={(value) => (reviewerId = value)}
						ariaLabel={m.review_client()}
						placeholder={m.review_client()}
						disabled={busy}
					/>
				{/if}
				{#if skipped}<p class="text-sm text-muted-foreground">{m.review_batch_skipped()}</p>{/if}
				{#if overLimit}<InlineNotice
						tone="warning"
						message={m.review_batch_limit({ limit: BATCH_REVIEW_LIMIT, count: overLimit })}
					/>{/if}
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
								class="size-11 shrink-0"
								aria-label={m.media_upload_remove({ name: post.label || post.id })}
								onclick={() => removePost(post.id)}
								disabled={busy}><ThemeIcon role="close" class="size-4" /></Button
							>
						</li>
					{/each}
				</ul>
				{#if clients.length}
					<label class="grid min-w-0 gap-1.5 text-sm font-medium"
						>{m.review_note()}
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
						disabled={busy}>{m.review_batch_remove_blocked()}</Button
					>
				{/if}
			</div>
			{#if clients.length}
				<Dialog.Footer class="shrink-0 flex-row flex-wrap justify-end">
					<Button type="button" variant="ghost" onclick={() => (open = false)} disabled={busy}
						>{m.common_cancel()}</Button
					>
					<Button
						type="submit"
						disabled={busy || !reviewer || !!team.error || !batchReviewSendable(posts.length)}
					>
						{busy
							? m.common_loading()
							: posts.length === 1
								? m.review_batch_send_one()
								: m.review_batch_send({ count: posts.length })}
					</Button>
				</Dialog.Footer>
			{/if}
		</form>
	</Dialog.Content>
</Dialog.Root>
