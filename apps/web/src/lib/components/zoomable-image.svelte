<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	let { src, alt }: { src: string; alt: string } = $props();
	let zoomed = $state(false);
</script>

<div class="max-h-[70dvh] overflow-auto overscroll-contain rounded-md bg-muted/30">
	<button
		type="button"
		class={zoomed ? 'block w-max min-w-full cursor-zoom-out' : 'block w-full cursor-zoom-in'}
		aria-label={zoomed ? m.common_zoom_out() : m.common_zoom_in()}
		onclick={() => (zoomed = !zoomed)}
	>
		<img
			{src}
			{alt}
			class={zoomed ? 'mx-auto max-w-none' : 'mx-auto max-h-[70dvh] max-w-full object-contain'}
		/>
	</button>
</div>
