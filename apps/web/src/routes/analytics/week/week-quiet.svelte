<!-- A week without a new post. It says so plainly and offers the way back. -->
<script lang="ts">
	import type { Week } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { formatCount } from '#lib/format-number.ts';

	let { week, onwrite }: { week: Week; onwrite?: () => void } = $props();

	const body = $derived(
		week.days < 7
			? m.week_quiet_now()
			: week.seen?.value
				? m.week_quiet_seen({ count: formatCount(week.seen.value) })
				: m.week_quiet_body()
	);
</script>

<div class="max-w-xl">
	<h2 class="text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
		{week.days < 7 ? m.week_so_far() : m.week_quiet_title()}
	</h2>
	<p class="mt-4 text-lg text-pretty text-muted-foreground">{body}</p>
	{#if onwrite}
		<Button variant="outline" class="mt-6" onclick={onwrite}>{m.ideate_unavailable_action()}</Button
		>
	{/if}
</div>
