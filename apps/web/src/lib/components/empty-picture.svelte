<script lang="ts">
	// A small drawing of a page with something in it, for its empty state. Decorative.
	let { of }: { of: 'posts' | 'inbox' | 'analytics' } = $props();

	const posts = [
		{ text: 'w-32', state: 'bg-success-foreground/60' },
		{ text: 'w-24', state: 'bg-action-focal' },
		{ text: 'w-28', state: '' }
	];
	const columns = [28, 40, 34, 52, 46, 88, 60];
</script>

<div class="w-64 max-w-full rounded-lg border bg-card p-4 text-start">
	{#if of === 'posts'}
		<div class="grid gap-3.5">
			{#each posts as post (post.text)}
				<div class="flex items-center gap-3">
					<span
						class={[
							'size-2 shrink-0 rounded-full',
							post.state || 'border border-dashed border-muted-foreground'
						]}
					></span>
					<span class="h-2 max-w-full rounded-full bg-foreground/15 {post.text}"></span>
					<span class="ms-auto h-2 w-8 shrink-0 rounded-full bg-foreground/8"></span>
				</div>
			{/each}
		</div>
	{:else if of === 'inbox'}
		<div class="grid gap-3">
			<div class="flex items-end gap-2">
				<span class="size-6 shrink-0 rounded-full bg-foreground/12"></span>
				<span class="grid gap-1.5 rounded-xl rounded-es-sm bg-muted px-3 py-2.5">
					<span class="h-2 w-28 rounded-full bg-foreground/20"></span>
					<span class="h-2 w-16 rounded-full bg-foreground/20"></span>
				</span>
			</div>
			<span class="ms-auto rounded-xl rounded-ee-sm bg-action-focal px-3 py-2.5">
				<span class="block h-2 w-20 rounded-full bg-action-focal-foreground/70"></span>
			</span>
		</div>
	{:else}
		<div class="flex h-20 items-end gap-2 border-b">
			{#each columns as height, index (index)}
				<span
					class={['flex-1 rounded-t-sm', index === 5 ? 'bg-chart-1' : 'bg-foreground/12']}
					style:height="{height}%"
				></span>
			{/each}
		</div>
	{/if}
</div>
