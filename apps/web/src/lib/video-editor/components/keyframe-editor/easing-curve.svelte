<script lang="ts">
	/** Curve thumbnail for one easing, scaled so overshoots stay inside the box. */
	import type { EasingConfig, EasingType } from '#lib/video-editor/project/types.ts';
	import { easingSamples } from '#lib/video-editor/timeline/easing.ts';

	let {
		easing,
		config = null,
		width = 44,
		height = 30,
		class: className = ''
	}: {
		easing: EasingType;
		config?: EasingConfig | null;
		width?: number;
		height?: number;
		class?: string;
	} = $props();

	const PAD = 3;
	const geometry = $derived.by(() => {
		const samples = easingSamples(easing, config, 40);
		const low = Math.min(0, ...samples.map((sample) => sample.y));
		const high = Math.max(1, ...samples.map((sample) => sample.y));
		const span = Math.max(0.001, high - low);
		const x = (value: number) => PAD + value * (width - PAD * 2);
		const y = (value: number) => height - PAD - ((value - low) / span) * (height - PAD * 2);
		return {
			path: samples
				.map((sample, index) => `${index === 0 ? 'M' : 'L'}${x(sample.x)},${y(sample.y)}`)
				.join(' '),
			base: y(0),
			top: y(1),
			start: { x: x(0), y: y(0) },
			end: { x: x(1), y: y(1) }
		};
	});
</script>

<svg
	class={className}
	{width}
	{height}
	viewBox="0 0 {width} {height}"
	aria-hidden="true"
	data-easing-curve={easing}
>
	<line
		x1={PAD}
		x2={width - PAD}
		y1={geometry.base}
		y2={geometry.base}
		class="stroke-[var(--video-editor-grid)]"
		stroke-width="1"
	/>
	<line
		x1={PAD}
		x2={width - PAD}
		y1={geometry.top}
		y2={geometry.top}
		class="stroke-[var(--video-editor-grid)]"
		stroke-width="1"
		stroke-dasharray="2 2"
	/>
	<path
		d={geometry.path}
		fill="none"
		class="stroke-current"
		stroke-width="1.75"
		stroke-linejoin="round"
		stroke-linecap="round"
	/>
	<circle cx={geometry.start.x} cy={geometry.start.y} r="1.75" class="fill-current" />
	<circle cx={geometry.end.x} cy={geometry.end.y} r="1.75" class="fill-current" />
</svg>
