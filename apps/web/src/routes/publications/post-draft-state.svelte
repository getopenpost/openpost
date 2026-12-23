<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { failedDestinations, liveDestinations, type PostItem } from './post-item.ts';
	import PostReview from './post-review.svelte';
	import { listNames, momentLabel } from './post-time.ts';

	/** What a draft still needs before it can go out, and what is already settled. */
	let { post, timeZone, now }: { post: PostItem; timeZone: string; now: number } = $props();

	const parts = $derived.by(() => {
		const { publication, destinations } = post;
		const segments = publication.segments ?? [];
		const hasText = Boolean(
			publication.source_text.trim() || segments.some((segment) => segment.body.trim())
		);
		const live = liveDestinations(post);
		return [
			failedDestinations(post).length > 0 && m.activity_status_failed(),
			live.length > 0 &&
				m.posts_live_on({
					networks: listNames([...new Set(live.map(({ platform }) => getPlatformName(platform)))])
				}),
			!hasText && m.posts_no_words(),
			!destinations.length && m.posts_no_account(),
			publication.scheduled_at &&
				m.posts_planned_for({ date: momentLabel(publication.scheduled_at, timeZone, now) })
		].filter(Boolean);
	});
</script>

{parts.join(' · ')}
<PostReview state={post.publication.review_state} after={parts.length > 0} />
