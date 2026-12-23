<script lang="ts">
	import { Dialog as PanelPrimitive } from 'bits-ui';

	let {
		ref = $bindable(null),
		type = 'button',
		...restProps
	}: PanelPrimitive.CloseProps = $props();
</script>

<PanelPrimitive.Close bind:ref data-slot="panel-close" {type} {...restProps} />
