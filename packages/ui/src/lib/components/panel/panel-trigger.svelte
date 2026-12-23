<script lang="ts">
	import { Dialog as PanelPrimitive } from 'bits-ui';

	let {
		ref = $bindable(null),
		type = 'button',
		...restProps
	}: PanelPrimitive.TriggerProps = $props();
</script>

<PanelPrimitive.Trigger bind:ref data-slot="panel-trigger" {type} {...restProps} />
