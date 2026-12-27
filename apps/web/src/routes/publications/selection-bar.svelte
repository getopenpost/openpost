<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { canSendForReview, reviewPostLabel } from './batch-review';
	import BatchReviewDialog from './batch-review-dialog.svelte';
	import BatchDeleteDialog from './batch-delete-dialog.svelte';
	import { formatCount } from '#lib/format-number.ts';
	import {
		DRAFT_PLAN_LIMIT,
		DRAFT_SELECTION_LIMIT,
		type DraftSelection
	} from './draft-selection.svelte.ts';
	import type { PostItem } from './post-item.ts';

	let {
		selection,
		posts,
		workspaceId
	}: { selection: DraftSelection; posts: PostItem[]; workspaceId: string } = $props();

	const visible = $derived(posts.map((post) => post.id));
	$effect(() => {
		const visibleSet = new Set(visible);
		if (selection.ids.some((id) => !visibleSet.has(id))) {
			selection.retainOnly(visibleSet);
		}
	});
	const picked = $derived.by(() => {
		const byId = new Map(posts.map((post) => [post.id, post]));
		return selection.ids.flatMap((id) => byId.get(id) ?? []);
	});
	const atLimit = $derived(picked.length === DRAFT_SELECTION_LIMIT);
	const allPicked = $derived(picked.length === posts.length || atLimit);
	const count = $derived(formatCount(picked.length));
	const reviewable = $derived(
		picked
			.filter(({ publication }) => canSendForReview(publication))
			.map(({ id, words, publication }) => ({
				id,
				revision: publication.revision,
				label: reviewPostLabel(publication.title, words)
			}))
	);
</script>

<div
	data-slot="mobile-action-bar"
	role="group"
	aria-label={m.common_selected({ count })}
	class="sticky bottom-4 z-20 mt-4 flex flex-wrap items-center gap-2 rounded-lg border bg-popover p-2 text-popover-foreground shadow-md max-md:bottom-[calc(var(--mobile-bottom-nav-clearance,0px)+0.75rem)]"
>
	<span class="ms-2 me-auto text-sm font-medium tabular-nums" role="status"
		>{m.common_selected({ count })}</span
	>
	{#if visible.length}
		<Button
			variant="ghost"
			size="sm"
			onclick={() =>
				allPicked ? selection.deselectMany(selection.ids) : selection.selectMany(visible)}
		>
			{allPicked
				? m.media_deselect_all()
				: visible.length > DRAFT_SELECTION_LIMIT
					? m.batch_select_up_to({ count: formatCount(DRAFT_SELECTION_LIMIT) })
					: m.common_select_all()}
		</Button>
	{/if}
	<Button variant="ghost" size="sm" onclick={selection.clear}>{m.common_cancel()}</Button>
	{#if picked.length}
		{#if workspaceCtx.currentWorkspace?.client_reviews_enabled}
			<BatchReviewDialog
				{workspaceId}
				posts={reviewable}
				skipped={reviewable.length < picked.length}
				onRemove={selection.remove}
				onSent={selection.clear}
			/>
		{/if}
		{#if picked.length <= DRAFT_PLAN_LIMIT}
			<Button
				size="sm"
				class="max-sm:grow"
				href={resolveAppPath(`/calendar?plan=${picked.map((post) => post.id).join(',')}`)}
			>
				{m.calendar_plan_draft_action()}
			</Button>
		{:else}
			<span class="text-xs text-muted-foreground"
				>{m.batch_plan_limit({ count: formatCount(DRAFT_PLAN_LIMIT) })}</span
			>
		{/if}
	{/if}
	<BatchDeleteDialog {selection} posts={picked} {workspaceId} />
	{#if visible.length > DRAFT_SELECTION_LIMIT}
		<span class="basis-full px-2 text-xs text-muted-foreground"
			>{m.batch_select_limit({ count: formatCount(DRAFT_SELECTION_LIMIT) })}</span
		>
	{/if}
</div>
