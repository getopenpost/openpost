<script lang="ts">
	import * as Dialog from './index';
	import type { DialogMobileLayout } from './dialog-content.svelte';
	let {
		mobileLayout,
		class: className,
		title = 'Placed dialog'
	}: { mobileLayout?: DialogMobileLayout; class?: string; title?: string } = $props();
</script>

<Dialog.Root open>
	<Dialog.Content {mobileLayout} class={className} data-testid="placed-dialog">
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>Its box must stay on screen.</Dialog.Description>
		</Dialog.Header>
	</Dialog.Content>
</Dialog.Root>
