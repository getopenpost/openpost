<script lang="ts">
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import { closeOnBack } from '../../back-to-close.svelte.js';
	import { setLayerContext } from '../layer-context.js';

	let { open = $bindable(false), ...restProps }: DialogPrimitive.RootProps = $props();

	setLayerContext(() => open);
	closeOnBack(() => open);
</script>

<DialogPrimitive.Root bind:open {...restProps} />
