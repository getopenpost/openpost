<script lang="ts">
	import { cn } from '../utils.js';

	/** The bar at the top of a bottom sheet. It says the sheet can be pulled down. */
	let { class: className }: { class?: string } = $props();
</script>

<div
	data-slot="drag-handle"
	aria-hidden="true"
	class={cn('absolute inset-x-0 top-0 z-10 grid h-5 touch-none place-items-center', className)}
>
	<span class="h-1 w-9 rounded-full bg-foreground/20"></span>
</div>
