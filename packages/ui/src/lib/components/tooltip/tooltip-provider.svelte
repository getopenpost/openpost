<script lang="ts">
	import { Tooltip as TooltipPrimitive } from 'bits-ui';
	import { markSharedTooltipProvider } from './tooltip-context.js';

	// A short pause before the first tooltip keeps passing pointers quiet; once one is
	// open, neighbours open at once, as in native toolbars.
	let {
		delayDuration = 450,
		skipDelayDuration = 300,
		...restProps
	}: TooltipPrimitive.ProviderProps = $props();

	markSharedTooltipProvider();
</script>

<TooltipPrimitive.Provider {delayDuration} {skipDelayDuration} {...restProps} />
