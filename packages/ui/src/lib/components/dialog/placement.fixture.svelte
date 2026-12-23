<script lang="ts">
	import * as Dialog from './index';
	import type { DialogMobileLayout, DialogSize } from './dialog-content.svelte';
	let {
		mobileLayout,
		class: className,
		title = 'Placed dialog',
		size,
		rows = 0,
		picture
	}: {
		mobileLayout?: DialogMobileLayout;
		class?: string;
		title?: string;
		size?: DialogSize;
		rows?: number;
		picture?: string;
	} = $props();
</script>

<Dialog.Root open>
	<Dialog.Content {mobileLayout} {size} class={className} data-testid="placed-dialog">
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>Its box must stay on screen.</Dialog.Description>
		</Dialog.Header>
		{#if picture}<img alt="" src={picture} />{/if}
		{#if rows}<div style:height={`${rows * 40}px`}>Rows</div>{/if}
	</Dialog.Content>
</Dialog.Root>
