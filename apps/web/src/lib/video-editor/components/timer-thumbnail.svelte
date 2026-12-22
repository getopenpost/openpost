<script lang="ts">
	import { renderTextItemRaster } from '../media/text-raster';
	import { requestTextFonts, textFontRevision } from '../typography/text-fonts.svelte';
	import { timerTextStyle, type TimerSettings } from '../timers/timer';
	import type { TimelineItem } from '../project/types';
	let { timer }: { timer: TimerSettings } = $props();
	let canvas: HTMLCanvasElement;
	$effect(() => {
		const context = canvas?.getContext('2d');
		if (!context) return;
		const item: TimelineItem = {
			id: 'preview',
			trackId: '',
			label: '',
			type: 'text',
			from: 0,
			durationInFrames: 300,
			timer,
			color: '#ffffff',
			fontSize: 50,
			fontWeight: 700,
			textAlign: 'center',
			verticalAlign: 'middle',
			...(timer.style === 'disc' && timerTextStyle('disc', 240))
		};
		textFontRevision();
		requestTextFonts(item);
		renderTextItemRaster(context, item, 320, 240, { absoluteFrame: 75, fps: 30 });
	});
</script>

<canvas
	bind:this={canvas}
	width="320"
	height="240"
	aria-hidden="true"
	class="aspect-[4/3] w-full rounded bg-[#171923]"
></canvas>
