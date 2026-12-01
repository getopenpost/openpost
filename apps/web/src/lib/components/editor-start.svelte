<script lang="ts">
	import type { Snippet } from 'svelte';
	import StudioToolHeader from '#lib/components/studio-tool-header.svelte';

	let {
		title,
		description = '',
		actions,
		center,
		back,
		children,
		heading = $bindable()
	}: {
		title: string;
		description?: string;
		actions: Snippet;
		/** Optional header middle, such as the Workspace new projects save to. */
		center?: Snippet;
		/** Replaces the header's "Back to Studio", for example with Sign in for guests. */
		back?: Snippet;
		children: Snippet;
		heading?: HTMLHeadingElement | null;
	} = $props();
</script>

<StudioToolHeader tool={title} {center} {back} />
<main class="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
	<div class="mb-8 flex flex-wrap items-center justify-between gap-5">
		<div class="flex min-w-0 items-center gap-4">
			<div class="min-w-0">
				<h1
					data-theme-type="title"
					data-app-title
					bind:this={heading}
					tabindex="-1"
					class="outline-none"
				>
					{title}
				</h1>
				{#if description}
					<p class="mt-1 max-w-xl text-sm leading-6 text-muted-foreground">{description}</p>
				{/if}
			</div>
		</div>
		<div class="flex flex-wrap items-center gap-2">{@render actions()}</div>
	</div>
	{@render children()}
</main>
