<script lang="ts">
	import { prefersReducedMotion } from '@openpost/dither/engine';
	import { Button, type ButtonProps } from '@openpost/ui/components/button';
	import { onMount, tick } from 'svelte';
	import {
		createPath,
		drawPlane,
		drawTrail,
		FOLD_INK,
		planeFaces,
		type Pose
	} from '@openpost/ui/plane';

	/**
	 * The trial button. A paper plane waits at the end of the label. Point at the button and it
	 * leaves behind the right edge, flies around the button and comes back in from the left. It
	 * passes behind the button and the words near it, so it never covers anything.
	 */
	let { children, class: className = '', ...rest }: ButtonProps = $props();

	/** Room around the button for the flight, in CSS pixels. */
	const AROUND = { x: 84, y: 64 };
	const FLIGHT = 1150;
	const PARKED: Pose = {
		x: 12,
		y: 11.5,
		s: 1,
		forward: [0.92, -0.3, 0.25],
		up: [-0.2, -0.72, 0.66]
	};
	const parked = planeFaces(PARKED, 8.6);

	let wrap: HTMLSpanElement;
	let slot: HTMLSpanElement;
	let canvas = $state<HTMLCanvasElement>();
	let flying = $state(false);
	let frame = 0;

	async function fly(event: PointerEvent) {
		if (flying || event.pointerType === 'touch' || prefersReducedMotion()) return;
		const plane = slot.firstElementChild;
		if (!plane) return;
		flying = true;
		await tick();
		const context = canvas?.getContext('2d');
		if (!canvas || !context) return;
		const [w, h] = [wrap.offsetWidth, wrap.offsetHeight];
		const density = Math.min(2, devicePixelRatio || 1);
		canvas.width = (w + AROUND.x * 2) * density;
		canvas.height = (h + AROUND.y * 2) * density;
		const [left, top, right] = [AROUND.x, AROUND.y, AROUND.x + w];
		const path = createPath(
			[
				{ x: right - 30, y: top + h * 0.5, s: 0.8 },
				{ x: right + 34, y: top + h * 0.22, s: 0.95 },
				{ x: right + 30, y: top - 24, s: 0.86 },
				{ x: left + w * 0.62, y: top - 38, s: 0.66 },
				{ x: left + w * 0.18, y: top - 34, s: 0.66 },
				{ x: left - 48, y: top - 6, s: 0.86 },
				{ x: left - 44, y: top + h * 0.82, s: 1.06 },
				{ x: left + 34, y: top + h * 0.5, s: 0.9 }
			],
			w * 1.4
		);
		const color = getComputedStyle(canvas).color;
		const away = plane.animate(
			{ transform: ['none', 'translate(130%, -22%) rotate(-6deg)'] },
			{ duration: 170, easing: 'cubic-bezier(0.5, 0, 0.9, 0.6)', fill: 'forwards' }
		);
		const from = performance.now() + 90;
		frame = requestAnimationFrame(function step(now) {
			const t = Math.min(1.35, Math.max(0, (now - from) / FLIGHT));
			context.setTransform(density, 0, 0, density, 0, 0);
			context.clearRect(0, 0, w + AROUND.x * 2, h + AROUND.y * 2);
			const at = Math.min(1, t);
			drawTrail(context, path, { from: Math.max(0, t - 0.42), to: at, fade: true }, color);
			if (t < 1) drawPlane(context, path.pose(at), 21);
			if (t >= 1 && away.playState !== 'idle') {
				away.cancel();
				plane.animate(
					{ transform: ['translate(-130%, 14%) rotate(4deg)', 'none'] },
					{ duration: 340, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' }
				);
			}
			if (t < 1.35) frame = requestAnimationFrame(step);
			else flying = false;
		});
	}
	onMount(() => () => cancelAnimationFrame(frame));
</script>

<span class="trial" bind:this={wrap}>
	<Button size="lg" {...rest} class="marketing-cta {className}" onpointerenter={fly}>
		{@render children?.()}
		<span class="slot" bind:this={slot} data-icon="inline-end" aria-hidden="true">
			<svg viewBox="0 0 24 24" class="size-6">
				{#each parked as { corners, fill }, index (index)}
					<path
						d="M{corners.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L')}Z"
						{fill}
						stroke={FOLD_INK}
						stroke-width="0.7"
						stroke-linejoin="round"
					/>
				{/each}
			</svg>
		</span>
	</Button>
	{#if flying}
		<canvas
			bind:this={canvas}
			style:inset="{-AROUND.y}px {-AROUND.x}px"
			style:width="calc(100% + {AROUND.x * 2}px)"
			style:height="calc(100% + {AROUND.y * 2}px)"
			aria-hidden="true"
		></canvas>
	{/if}
</span>

<style>
	.trial {
		position: relative;
		display: inline-flex;
		max-width: 100%;
	}
	/* The plane leaves and comes back through this small window. */
	.slot {
		--edge: min(1.5rem, 7.5vw);
		display: inline-grid;
		margin-block: -0.25rem;
		/* Reaches the edge of the button, so the plane goes behind it there. */
		margin-inline-end: calc(var(--edge) * -1);
		padding-inline-end: var(--edge);
		overflow: clip;
		overflow-clip-margin: 1px;
	}
	canvas {
		position: absolute;
		z-index: -1;
		color: #b9552c;
		pointer-events: none;
	}
	:global(.dark) canvas {
		color: #f3dcc4;
	}
</style>
