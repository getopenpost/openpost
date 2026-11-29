<script lang="ts">
	import { Tooltip as TooltipPrimitive } from 'bits-ui';
	import TooltipProvider from './tooltip-provider.svelte';
	import { hasSharedTooltipProvider } from './tooltip-context.js';

	let { open = $bindable(false), ...restProps }: TooltipPrimitive.RootProps = $props();

	// Join the app's shared provider when there is one, so delays are grouped.
	const shared = hasSharedTooltipProvider();
</script>

{#if shared}
	<TooltipPrimitive.Root bind:open {...restProps} />
{:else}
	<TooltipProvider>
		<TooltipPrimitive.Root bind:open {...restProps} />
	</TooltipProvider>
{/if}
