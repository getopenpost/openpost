<script lang="ts">
	import { Tooltip as TooltipPrimitive } from 'bits-ui';
	import { markSharedTooltipProvider } from './tooltip-context.js';

	// A short pause before the first tooltip keeps passing pointers quiet; once one is
	// open, neighbours open at once, as in native toolbars. Focus that a tap or a closing
	// dialog puts on a control is not a question about it, so only the keyboard's opens one.
	let {
		delayDuration = 700,
		skipDelayDuration = 300,
		ignoreNonKeyboardFocus = true,
		...restProps
	}: TooltipPrimitive.ProviderProps = $props();

	markSharedTooltipProvider();
</script>

<TooltipPrimitive.Provider {delayDuration} {skipDelayDuration} {ignoreNonKeyboardFocus} {...restProps} />
