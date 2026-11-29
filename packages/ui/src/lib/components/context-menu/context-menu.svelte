<script lang="ts">
	import { documentDirection } from '../menu-styles.js';
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';

	let {
		open = $bindable(false),
		dir = documentDirection(),
		...restProps
	}: ContextMenuPrimitive.RootProps = $props();
</script>

<ContextMenuPrimitive.Root bind:open {dir} {...restProps} />
