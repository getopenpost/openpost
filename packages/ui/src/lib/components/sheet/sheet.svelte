<script lang="ts">
	import { Dialog as SheetPrimitive } from 'bits-ui';
	import { closeOnBack } from '../../back-to-close.svelte.js';
	import { setLayerContext } from '../layer-context.js';

	let { open = $bindable(false), ...restProps }: SheetPrimitive.RootProps = $props();

	setLayerContext(() => open);
	closeOnBack(() => open);
</script>

<SheetPrimitive.Root bind:open {...restProps} />
