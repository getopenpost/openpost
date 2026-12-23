<!-- Holds the place of a small section while it loads. A quick load shows nothing at all. -->
<script lang="ts">
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { createDelayedVisibility } from '#lib/query/presentation.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		rows = 2,
		height = 'h-11',
		class: className = ''
	}: {
		rows?: number;
		/** The height of one real row. */ height?: string;
		class?: string;
	} = $props();

	const visible = createDelayedVisibility(() => true);
</script>

<div class={['grid gap-2', className]} role="status">
	<span class="sr-only">{m.common_loading()}</span>
	{#each { length: rows } as _, index (index)}
		<Skeleton class={[height, !visible.current && 'invisible']} />
	{/each}
</div>
