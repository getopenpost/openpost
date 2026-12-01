<!--
	A panel that loads its code on first use. While the chunk loads it shows skeleton rows (after a
	short delay, so a cached chunk never flashes), and a failed load says so with Retry instead of
	leaving the panel blank.
-->
<script lang="ts" generics="T">
	import type { Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Skeleton } from '#lib/components/ui/skeleton/index.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { createDelayedVisibility } from '#lib/query/presentation.svelte.ts';

	let {
		load,
		children,
		rows = 4,
		skeleton = 'rows',
		class: className = ''
	}: {
		load: () => Promise<T>;
		children: Snippet<[T]>;
		/** Skeleton rows while loading; 0 keeps the space empty (inline panels). */
		rows?: number;
		/** `gallery` shows thumbnail-shaped placeholders for browsers of tiles. */
		skeleton?: 'rows' | 'gallery';
		class?: string;
	} = $props();

	let attempt = $state(0);
	const pending = $derived.by(() => {
		void attempt;
		return load();
	});
	// The pending branch only exists while loading, so the delay needs no loading flag.
	const delayed = createDelayedVisibility(() => true);
	const rowKeys = $derived(Array.from({ length: rows }, (_, index) => `row-${index}`));
</script>

{#await pending}
	{#if rows > 0 && delayed.current}
		<div
			class="flex flex-col gap-2 p-2 {className}"
			role="status"
			aria-busy="true"
			data-testid="editor-lazy-panel-loading"
		>
			<span class="sr-only">{m.common_loading()}</span>
			{#if skeleton === 'gallery'}
				<div class="grid grid-cols-2 gap-2">
					{#each rowKeys as key (key)}
						<div class="flex flex-col gap-1">
							<Skeleton class="aspect-video w-full rounded" />
							<Skeleton class="h-3 w-2/3 rounded" />
						</div>
					{/each}
				</div>
			{:else}
				{#each rowKeys as key (key)}
					<Skeleton class="h-7 w-full rounded" />
				{/each}
			{/if}
		</div>
	{/if}
{:then module}
	{@render children(module)}
{:catch}
	<div class="p-2 {className}">
		<InlineNotice tone="error" size="compact" message={m.video_editor_panel_load_failed()}>
			{#snippet actions()}
				<Button size="sm" variant="outline" onclick={() => attempt++}>{m.common_retry()}</Button>
			{/snippet}
		</InlineNotice>
	</div>
{/await}
