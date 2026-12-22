<script lang="ts">
	import { DitherShader } from '@openpost/ui/components/dither';
	import { RIDGELINES } from '../scenes';
	import Tile from './Tile.svelte';

	// One line per post. Pointing at a line lifts it. The shader reads this object on every frame.
	const uniforms: { pointer: [number, number, number] } = { pointer: [0.5, 0.5, 0] };
	// The same plot, drawn once for browsers without WebGL or scripts.
	const still = Array.from({ length: 12 }, (_, line) => {
		const base = 34 + line * 14;
		const points = Array.from({ length: 41 }, (_, step) => {
			const x = step / 40;
			const near = Math.exp(-Math.pow((x - 0.62) / 0.17, 2));
			const peak = Math.abs(Math.sin(step * 1.7 + line * 2.3) * Math.cos(step * 0.6 - line));
			return `${step * 10},${(base - near * peak * 40).toFixed(1)}`;
		});
		return `M${points.join('L')}`;
	});
	function lift(event: PointerEvent) {
		if (!(event.currentTarget instanceof HTMLElement)) return;
		const box = event.currentTarget.getBoundingClientRect();
		uniforms.pointer = [
			(event.clientX - box.left) / box.width,
			((event.clientY - box.top) / box.height - 0.2) / 0.78,
			1
		];
	}
</script>

<Tile
	id="tile-reach"
	title="See what lands."
	text="Views, reach, and engagement, where the network reports them."
	href="https://openpo.st/docs/guides/analytics"
	link="Explore analytics"
	tone="ink"
>
	<div
		class="plot"
		role="presentation"
		onpointermove={lift}
		onpointerleave={() => (uniforms.pointer[2] = 0)}
	>
		<DitherShader
			class="size-full"
			field={RIDGELINES}
			{uniforms}
			palette={['transparent', '#5f5148', '#ff7a1f', '#ffd27a']}
			cell={1.5}
			levels={64}
			fps={40}
			stillTime={8}
		>
			{#snippet fallback()}
				<svg viewBox="0 0 400 200" preserveAspectRatio="none">
					{#each still as line (line)}<path d={line} />{/each}
				</svg>
			{/snippet}
		</DitherShader>
		<span class="note">Sample data</span>
	</div>
</Tile>

<style>
	.plot {
		position: absolute;
		inset: -1.5rem 0 0;
	}
	.note {
		position: absolute;
		inset: auto auto 1rem 1rem;
		padding: 0.25rem 0.625rem;
		border-radius: 0.5rem;
		background: #17120f;
		font-size: 0.875rem;
	}
	svg {
		position: absolute;
		inset: 20% 0 0;
		width: 100%;
		height: 80%;
	}
	path {
		fill: #17120f;
		stroke: #ff7a1f;
		stroke-width: 1.5;
		vector-effect: non-scaling-stroke;
	}
</style>
