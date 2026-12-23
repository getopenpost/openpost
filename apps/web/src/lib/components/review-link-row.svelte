<!-- One review link as the team sees it: what it covers, who used it, and a way to end it. -->
<script lang="ts">
	import type { ReviewLink } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { queryClient } from '#lib/query/client.ts';
	import { publicationReviewKeys } from '@openpost/query-catalog';
	import { reviewLinkState, stopReviewLink } from '#lib/review-links.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		workspaceId,
		link,
		showPosts = true
	}: {
		workspaceId: string;
		link: ReviewLink;
		/** Off where the post is already named around it. */
		showPosts?: boolean;
	} = $props();
	let busy = $state(false),
		error = $state('');
	const named = $derived(link.posts.slice(0, 4));
	const more = $derived(link.posts.length - named.length);
	const moment = $derived(
		new Intl.DateTimeFormat(getLocaleTag(), { dateStyle: 'medium', timeStyle: 'short' })
	);
	const facts = $derived(
		[
			reviewLinkState(link),
			link.opened_at
				? m.review_link_opened({ date: moment.format(new Date(link.opened_at)) })
				: m.review_link_unopened(),
			link.created_by_name ? m.review_link_made_by({ name: link.created_by_name }) : ''
		].filter(Boolean)
	);
	const decision = $derived.by(() => {
		const last = link.last_decision;
		if (!last || !showPosts) return '';
		return m.review_link_last({ name: last.name, date: moment.format(new Date(last.at)) });
	});
	function answer(state: ReviewLink['posts'][number]['state']) {
		if (state === 'approved') return m.engagement_review_approved();
		if (state === 'changes_requested') return m.review_changes_requested();
		return state === 'updating' ? m.review_needs_review() : m.approve_unanswered();
	}
	async function stop() {
		if (busy) return;
		busy = true;
		error = '';
		try {
			await stopReviewLink(workspaceId, link.id);
			await queryClient.invalidateQueries({ queryKey: publicationReviewKeys.all(workspaceId) });
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.review_failed();
		} finally {
			busy = false;
		}
	}
</script>

<div class="flex min-w-0 items-start justify-between gap-3">
	<div class="grid min-w-0 gap-0.5 text-sm wrap-anywhere">
		{#if showPosts}
			<ul>
				{#each named as post (post.id)}
					<li>
						<bdi class="font-medium">{post.label}</bdi>
						<span class="text-muted-foreground"> · {answer(post.state)}</span>
					</li>
				{:else}
					<li class="font-medium">{m.review_link_no_posts()}</li>
				{/each}
				{#if more > 0}<li class="text-muted-foreground">
						{m.review_link_more({ count: more })}
					</li>{/if}
			</ul>
		{/if}
		<p class="text-muted-foreground">{facts.join(' · ')}</p>
		{#if decision}<p class="text-muted-foreground">{decision}</p>{/if}
		{#if error}<p class="text-destructive" role="alert">{error}</p>{/if}
	</div>
	{#if link.status === 'open'}
		<Button
			size="sm"
			variant="outline"
			class="min-h-11 shrink-0 md:min-h-0"
			onclick={() => void stop()}
			disabled={busy}>{m.video_editor_stop()}</Button
		>
	{/if}
</div>
