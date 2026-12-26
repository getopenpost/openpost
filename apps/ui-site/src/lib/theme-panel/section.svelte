<script lang="ts" module>
	/** Which sections are open, by title. They stay that way from page to page. */
	const opened = $state<Record<string, boolean>>({});
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';

	let {
		title,
		open = false,
		children
	}: { title: string; open?: boolean; children: Snippet } = $props();
	const id = $props.id();
	const shown = $derived(opened[title] ?? open);
</script>

<section class="border-b border-border last:border-b-0">
	<h3>
		<button
			type="button"
			aria-expanded={shown}
			aria-controls={id}
			class="flex h-11 w-full items-center justify-between gap-2 px-4 text-start text-sm font-medium outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
			onclick={() => (opened[title] = !shown)}
		>
			<span class="truncate">{title}</span>
			<ChevronDown
				class={[
					'size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
					shown && 'rotate-180'
				]}
			/>
		</button>
	</h3>
	{#if shown}<div {id} class="flex flex-col gap-1 px-4 pb-4">{@render children()}</div>{/if}
</section>
