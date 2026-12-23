<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { canSendForReview, reviewPostLabel } from './batch-review';
	import BatchReviewDialog from './batch-review-dialog.svelte';
	import type { DraftSelection } from './draft-selection.svelte.ts';
	import type { PostItem } from './post-item.ts';

	let {
		selection,
		posts,
		workspaceId
	}: { selection: DraftSelection; posts: PostItem[]; workspaceId: string } = $props();

	const picked = $derived(
		selection.ids.flatMap((id) => posts.find((post) => post.id === id) ?? [])
	);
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
	aria-label={m.common_selected({ count: selection.ids.length })}
	class="sticky bottom-4 z-20 mt-4 flex flex-wrap items-center gap-2 rounded-lg border bg-popover py-2 ps-4 pe-2 text-popover-foreground shadow-md max-md:bottom-[calc(var(--mobile-bottom-nav-clearance,0px)+0.75rem)]"
>
	<span class="me-auto text-sm font-medium tabular-nums" role="status"
		>{m.common_selected({ count: selection.ids.length })}</span
	>
	<Button variant="ghost" size="sm" onclick={selection.clear}>{m.common_cancel()}</Button>
	<div class="flex gap-2 max-sm:w-full max-sm:pe-2 max-sm:*:flex-1">
		{#if workspaceCtx.currentWorkspace?.client_reviews_enabled}
			<BatchReviewDialog
				{workspaceId}
				posts={reviewable}
				skipped={reviewable.length < picked.length}
				onRemove={selection.remove}
				onSent={selection.clear}
			/>
		{/if}
		<Button size="sm" href={resolveAppPath(`/calendar?plan=${selection.ids.join(',')}`)}
			>{m.calendar_plan_draft_action()}</Button
		>
	</div>
</div>
