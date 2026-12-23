<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	let { stars, class: className }: { stars: number; class?: string } = $props();
</script>

<!-- Five marks read faster than "4/5". The rating keeps its words for screen readers. -->
<span
	class={['inline-block tracking-[0.08em] whitespace-nowrap', className]}
	role="img"
	aria-label={m.engagement_review_rating({ stars })}
	><span class="text-foreground" aria-hidden="true">{'★'.repeat(stars)}</span><span
		class="text-muted-foreground/40"
		aria-hidden="true">{'★'.repeat(Math.max(0, 5 - stars))}</span
	></span
>
