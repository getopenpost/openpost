<script lang="ts">
	// A small drawing of a page with something in it, for its empty state. Decorative.
	let {
		of
	}: { of: 'posts' | 'inbox' | 'analytics' | 'media' | 'links' | 'automations' | 'notes' } =
		$props();

	const posts = [
		{ text: 'w-32', state: 'bg-success-foreground/60' },
		{ text: 'w-24', state: 'bg-action-focal' },
		{ text: 'w-28', state: '' }
	];
	const columns = [28, 40, 34, 52, 46, 88, 60];
	const visits = ['w-full', 'w-3/5', 'w-1/3'];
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
	{:else if of === 'media'}
		<div class="grid h-24 grid-cols-6 grid-rows-2 gap-1.5">
			<span class="col-span-2 rounded-md bg-foreground/12"></span>
			<span class="col-span-4 overflow-hidden rounded-md bg-action-focal/15">
				<svg viewBox="0 0 96 28" class="size-full" preserveAspectRatio="xMidYMax slice">
					<circle cx="70" cy="9" r="4" class="fill-action-focal" />
					<path d="M0 28 26 9l16 12 9-6 45 13z" class="fill-action-focal/70" />
				</svg>
			</span>
			<span class="col-span-3 rounded-md bg-foreground/8"></span>
			<span class="col-span-1 rounded-md bg-foreground/20"></span>
			<span class="col-span-2 rounded-md bg-foreground/12"></span>
		</div>
	{:else if of === 'links'}
		<div class="grid gap-3.5">
			<div class="flex items-center gap-1.5 rounded-full border bg-background px-3 py-2.5">
				<span class="h-2 w-20 rounded-full bg-foreground/15"></span>
				<span class="h-2 w-12 rounded-full bg-action-focal"></span>
			</div>
			<div class="grid gap-2">
				{#each visits as visit (visit)}
					<span class="h-2 rounded-full bg-foreground/12 {visit}"></span>
				{/each}
			</div>
		</div>
	{:else if of === 'automations'}
		<div class="flex items-center py-3">
			<span class="grid size-12 shrink-0 place-items-center rounded-lg border bg-background">
				<span class="size-4 rounded-full border-2 border-foreground/30"></span>
			</span>
			<span class="h-px flex-1 bg-foreground/25"></span>
			<span
				class="grid size-12 shrink-0 content-center gap-1.5 rounded-lg border bg-background p-2.5"
			>
				<span class="h-1.5 rounded-full bg-foreground/20"></span>
				<span class="h-1.5 w-2/3 rounded-full bg-foreground/20"></span>
			</span>
			<span class="h-px flex-1 bg-foreground/25"></span>
			<span class="grid size-12 shrink-0 content-center gap-1.5 rounded-lg bg-action-focal p-2.5">
				<span class="h-1.5 rounded-full bg-action-focal-foreground/70"></span>
				<span class="h-1.5 w-1/2 rounded-full bg-action-focal-foreground/70"></span>
			</span>
		</div>
	{:else if of === 'notes'}
		<div class="grid grid-cols-2 gap-3">
			<div class="grid content-start gap-2 rounded-md bg-muted p-3">
				<span class="h-2 rounded-full bg-foreground/20"></span>
				<span class="h-2 w-4/5 rounded-full bg-foreground/20"></span>
				<span class="h-2 w-1/2 rounded-full bg-foreground/20"></span>
			</div>
			<div class="grid content-between gap-3 rounded-md bg-muted p-3">
				<span class="h-7 rounded-sm bg-foreground/12"></span>
				<span class="h-2 w-3/5 rounded-full bg-action-focal"></span>
			</div>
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
