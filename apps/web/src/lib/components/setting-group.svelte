<script lang="ts">
	import type { ComponentProps, Snippet } from 'svelte';
	import SectionHeader from '#lib/components/section-header.svelte';

	/** Settings that belong together, parted by hairlines and never boxed. */
	interface Props {
		id?: string;
		title?: string;
		description?: string;
		actions?: ComponentProps<typeof SectionHeader>['actions'];
		children?: Snippet;
	}

	let { id, title, description, actions, children }: Props = $props();
</script>

<section {id} data-slot="setting-group" class="min-w-0 scroll-mt-24" aria-label={title}>
	{#if title}<SectionHeader {title} {description} {actions} />{/if}
	{#if children}<div class={['divide-y', title && 'mt-1.5']}>{@render children()}</div>{/if}
</section>
