<script lang="ts">
	import * as Dialog from './index';
	import type { DialogMobileLayout } from './dialog-content.svelte';
	let { mobileLayout, class: className }: { mobileLayout?: DialogMobileLayout; class?: string } =
		$props();
</script>

<Dialog.Root open>
	<Dialog.Content {mobileLayout} class={className} data-testid="placed-dialog">
		<Dialog.Title>Placed dialog</Dialog.Title>
		<Dialog.Description>Its box must stay on screen.</Dialog.Description>
	</Dialog.Content>
</Dialog.Root>
