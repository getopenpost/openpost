<!-- Small geometric picture for each split-screen, PiP, and side-fill layout preset. -->
<script lang="ts">
	import type { BentoLayoutPreset } from '../timeline/bento-layout.ts';

	let {
		preset,
		vertical = false
	}: {
		preset: BentoLayoutPreset;
		vertical?: boolean;
	} = $props();

	interface CellBox {
		x: number;
		y: number;
		w: number;
		h: number;
		accent?: boolean;
		dashed?: boolean;
	}

	const viewW = $derived(vertical ? 20 : 32);
	const viewH = $derived(vertical ? 30 : 20);

	const boxes = $derived.by((): CellBox[] => {
		const w = viewW;
		const h = viewH;
		const g = 1.8;
		switch (preset) {
			case 'side-by-side':
			case 'row':
			case 'two-vertical': {
				const cw = (w - g) / 2;
				return [
					{ x: 0, y: 0, w: cw, h },
					{ x: cw + g, y: 0, w: cw, h }
				];
			}
			case 'stacked':
			case 'column': {
				const ch = (h - g) / 2;
				return [
					{ x: 0, y: 0, w, h: ch },
					{ x: 0, y: ch + g, w, h: ch }
				];
			}
			case 'three-row':
			case 'three-vertical': {
				const cw = (w - g * 2) / 3;
				return [
					{ x: 0, y: 0, w: cw, h },
					{ x: cw + g, y: 0, w: cw, h },
					{ x: (cw + g) * 2, y: 0, w: cw, h }
				];
			}
			case 'one-big-two-small':
			case 'focus-sidebar':
				if (vertical) {
					const topH = ((h - g) * 2) / 3;
					const botH = (h - g) / 3;
					const cw = (w - g) / 2;
					return [
						{ x: 0, y: 0, w, h: topH },
						{ x: 0, y: topH + g, w: cw, h: botH },
						{ x: cw + g, y: topH + g, w: cw, h: botH }
					];
				} else {
					const leftW = ((w - g) * 2) / 3;
					const rightW = (w - g) / 3;
					const ch = (h - g) / 2;
					return [
						{ x: 0, y: 0, w: leftW, h },
						{ x: leftW + g, y: 0, w: rightW, h: ch },
						{ x: leftW + g, y: ch + g, w: rightW, h: ch }
					];
				}
			case 'grid-4':
			case 'grid':
			case 'auto': {
				const cw = (w - g) / 2;
				const ch = (h - g) / 2;
				return [
					{ x: 0, y: 0, w: cw, h: ch },
					{ x: cw + g, y: 0, w: cw, h: ch },
					{ x: 0, y: ch + g, w: cw, h: ch },
					{ x: cw + g, y: ch + g, w: cw, h: ch }
				];
			}
			case 'vertical-beside-wide':
			case 'side-fill-clip':
				if (vertical) {
					const topH = h * 0.36;
					return [
						{ x: 0, y: 0, w, h: topH },
						{ x: 0, y: topH + g, w, h: h - topH - g }
					];
				} else {
					const phoneW = w * 0.34;
					return [
						{ x: 0, y: 0, w: phoneW, h, accent: true },
						{ x: phoneW + g, y: 0, w: w - phoneW - g, h }
					];
				}
			case 'pip-tl':
				return [
					{ x: 0, y: 0, w, h },
					{ x: 2.2, y: 2.2, w: w * 0.34, h: h * 0.36, accent: true }
				];
			case 'pip-tr':
				return [
					{ x: 0, y: 0, w, h },
					{ x: w - w * 0.34 - 2.2, y: 2.2, w: w * 0.34, h: h * 0.36, accent: true }
				];
			case 'pip-bl':
				return [
					{ x: 0, y: 0, w, h },
					{ x: 2.2, y: h - h * 0.36 - 2.2, w: w * 0.34, h: h * 0.36, accent: true }
				];
			case 'pip-br':
			case 'pip':
				return [
					{ x: 0, y: 0, w, h },
					{
						x: w - w * 0.34 - 2.2,
						y: h - h * 0.36 - 2.2,
						w: w * 0.34,
						h: h * 0.36,
						accent: true
					}
				];
			case 'side-fill-blur': {
				const centerW = w * 0.4;
				const sideW = (w - centerW) / 2;
				return [
					{ x: 0, y: 0, w: sideW - 0.6, h, dashed: true },
					{ x: sideW, y: 0, w: centerW, h, accent: true },
					{ x: sideW + centerW + 0.6, y: 0, w: sideW - 0.6, h, dashed: true }
				];
			}
			case 'side-fill-color': {
				const centerW = w * 0.4;
				return [
					{ x: 0, y: 0, w, h },
					{ x: (w - centerW) / 2, y: 0, w: centerW, h, accent: true }
				];
			}
		}
	});
</script>

<svg
	width={viewW}
	height={viewH}
	viewBox={`0 0 ${viewW} ${viewH}`}
	class="shrink-0"
	aria-hidden="true"
>
	{#each boxes as box, index (index)}
		<rect
			x={box.x + 0.4}
			y={box.y + 0.4}
			width={Math.max(1, box.w - 0.8)}
			height={Math.max(1, box.h - 0.8)}
			rx="1.5"
			fill={box.accent
				? 'currentColor'
				: box.dashed
					? 'color-mix(in oklch, currentColor 18%, transparent)'
					: 'color-mix(in oklch, currentColor 28%, transparent)'}
			stroke="currentColor"
			stroke-width="0.9"
			stroke-dasharray={box.dashed ? '1.6 1.2' : undefined}
		/>
	{/each}
</svg>
