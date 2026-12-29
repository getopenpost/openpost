<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { client } from '#lib/api/client.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { formatCount } from '#lib/format-number.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { reviewPostLabel } from './batch-review';
	import type { DraftSelection } from './draft-selection.svelte.ts';
	import type { PostItem } from './post-item.ts';

	let {
		selection,
		posts,
		workspaceId
	}: {
		selection: DraftSelection;
		posts: PostItem[];
		workspaceId: string;
	} = $props();

	let open = $state(false);
	let targets = $state.raw<PostItem[]>([]);
	let failures = $state.raw<{ id: string; label: string; reason: string; missing?: boolean }[]>([]);
	let trigger = $state<HTMLButtonElement | null>(null);
	let destroyed = false;
	onDestroy(() => {
		destroyed = true;
	});

	$effect(() => {
		if (!failures.length) return;
		const next = failures.filter(({ id, missing }) => missing || selection.has(id));
		if (next.length !== failures.length) failures = next;
	});

	function ask() {
		// A refetch while the dialog is open must not silently approve newer revisions.
		failures = [];
		targets = posts;
		open = true;
	}

	async function remove(): Promise<DestructiveActionOutcome> {
		const workspace = workspaceId;
		const session = captureQueryMutationSession();
		const current = () =>
			!destroyed && workspace === workspaceId && queryMutationSessionIsCurrent(session);
		const publications = targets.map(({ id, publication }) => ({
			id,
			expected_revision: publication.revision
		}));
		try {
			const result = await client.POST('/publications/batch-delete', {
				body: { workspace_id: workspace, confirm: true, publications }
			});
			if (!current()) return { ok: false };
			if (!result.data) throw apiProblem(result);
			const { deleted, failed } = result.data;
			ui.invalidatePublications(
				{ workspaceId: workspace, scopes: ['activity', 'calendar', 'drafts'] },
				{ immediate: true }
			);
			if (!failed.length) {
				failures = [];
				selection.clear();
				return {
					ok: true,
					successMessage:
						deleted === 1
							? m.sidebar_delete_draft_success()
							: m.batch_deleted({ count: formatCount(deleted) })
				};
			}
			// Posts that are already gone (404) must not linger as ghost IDs in the selection.
			selection.retainOnly(
				new Set(failed.filter((item) => item.status !== 404).map((item) => item.id))
			);
			const byId = new Map(targets.map((post) => [post.id, post]));
			failures = failed.map(({ id, status, code, message }) => {
				const post = byId.get(id);
				const label = post && reviewPostLabel(post.publication.title, post.words);
				return {
					id,
					label: label || id,
					reason: code === 'draft_revision_conflict' ? m.batch_delete_changed() : message,
					missing: status === 404
				};
			});
			return { ok: true, returnFocus: trigger };
		} catch (cause) {
			return {
				ok: false,
				message: current() ? toUserMessage(cause, m.batch_delete_failed()) : undefined
			};
		}
	}
</script>

{#if posts.length}
	<Button size="sm" variant="destructive" class="max-sm:grow" bind:ref={trigger} onclick={ask}>
		{m.common_delete()}
	</Button>
{/if}
<DestructiveConfirmDialog
	bind:open
	title={targets.length === 1
		? m.batch_delete_one()
		: m.batch_delete_many({ count: formatCount(targets.length) })}
	description={targets.length === 1 ? m.compose_delete_draft_body() : m.batch_delete_body()}
	returnFocus={trigger}
	onConfirm={remove}
/>
{#if failures.length}
	<InlineNotice
		tone="error"
		class="basis-full"
		message={failures.length === 1
			? m.batch_delete_remaining_one()
			: m.batch_delete_remaining({ count: formatCount(failures.length) })}
	>
		<ul class="mt-1 max-h-[25dvh] space-y-1 overflow-y-auto">
			{#each failures as failure (failure.id)}
				<li class="wrap-anywhere">
					<strong><bdi>{failure.label}</bdi></strong> · {failure.reason}
				</li>
			{/each}
		</ul>
		{#snippet actions()}
			{#if failures.every((failure) => failure.missing)}
				<Button variant="ghost" size="sm" onclick={() => (failures = [])}>
					{m.common_dismiss()}
				</Button>
			{/if}
		{/snippet}
	</InlineNotice>
{/if}
