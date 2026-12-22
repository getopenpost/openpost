<script lang="ts">
	import { createFrameLoop, prefersReducedMotion } from '@openpost/dither/engine';
	import { onMount } from 'svelte';
	import {
		blendPose,
		createPath,
		drawPlane,
		drawTrail,
		type Path,
		type Pose
	} from '@openpost/ui/plane';

	/**
	 * A paper plane circles the headline once and lands on the product window. Move close to it and
	 * it takes off again. It passes behind the words, so it never covers them.
	 */
	let canvas: HTMLCanvasElement;
	/** Path pixels per second. */
	const SPEED = 560;
	const PERCHED: Pick<Pose, 'forward' | 'up'> = {
		forward: [0.86, -0.12, 0.46],
		up: [-0.08, -0.86, 0.5]
	};

	onMount(() => {
		const hero = canvas.closest<HTMLElement>('.hero');
		const context = canvas.getContext('2d');
		if (!hero || !context) return;
		const still = prefersReducedMotion();
		let path: Path | undefined;
		let perch: Pose = { x: 0, y: 0, s: 1, ...PERCHED };
		let size = 40;
		let flown = 0;
		let resting = still;
		let color = '';
		let origin: 'left' | 'perch' = 'left';

		const plan = (from: 'left' | 'perch') => {
			origin = from;
			const box = hero.getBoundingClientRect();
			const inside = (selector: string) => {
				const node = hero.querySelector(selector)?.getBoundingClientRect() ?? box;
				return {
					left: node.left - box.left,
					right: node.right - box.left,
					top: node.top - box.top,
					bottom: node.bottom - box.top
				};
			};
			const title = inside('h1');
			const note = inside('.trial-note');
			const tour = inside('.stage');
			const width = box.width;
			const wide = width >= 960;
			size = wide ? Math.min(46, width * 0.031) : 27;
			perch = {
				x: tour.right - (wide ? (tour.right - tour.left) * 0.11 : 58),
				y: tour.top - size * 0.42,
				s: 1,
				...PERCHED
			};
			const front = (note.bottom + tour.top) / 2 + 6;
			const start =
				from === 'left'
					? { x: -90, y: front - 40, s: 0.92 }
					: { x: perch.x, y: perch.y, s: perch.s };
			if (!wide) {
				path = createPath(
					from === 'left'
						? [
								start,
								{ x: width * 0.3, y: front - 8, s: 0.86 },
								{ x: width * 0.58, y: front - 14, s: 0.94 },
								perch
							]
						: [
								start,
								{ x: width + 60, y: front - 50, s: 1 },
								{ x: width + 60, y: front - 60, s: 0.6 },
								{ x: width * 0.5, y: front - 26, s: 0.62 },
								{ x: -60, y: front - 14, s: 0.75 },
								{ x: -60, y: front, s: 0.86 },
								{ x: width * 0.5, y: front - 6, s: 0.94 },
								perch
							],
					width * 2
				);
				return;
			}
			const center = (title.left + title.right) / 2;
			const reach = Math.min(width * 0.43, 660);
			const back = title.top - 34;
			/** Degrees around the headline: 90 is in front, 0 the right side, -90 behind. */
			const around = (degrees: number) => {
				const angle = (degrees * Math.PI) / 180;
				const near = (Math.sin(angle) + 1) / 2;
				const s = 0.42 + 0.58 * near;
				return { x: center + Math.cos(angle) * reach * s, y: back + (front - back) * near, s };
			};
			const lap = [45, 8, -30, -90, -150, -188, -225];
			path = createPath(
				[
					start,
					...(from === 'left'
						? [around(135), around(90)]
						: [{ x: perch.x + 90, y: perch.y - 60, s: 1 }]),
					...(from === 'left' ? lap : lap.slice(1)).map(around),
					{ x: center + reach * 0.05, y: front - 26, s: 1 },
					{ x: perch.x - 150, y: perch.y - 46, s: 1 },
					perch
				],
				reach * 3.4
			);
		};
		const draw = (_time: number, delta: number) => {
			const density = canvas.width / Math.max(1, canvas.clientWidth);
			context.setTransform(density, 0, 0, density, 0, 0);
			context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
			if (!path) return;
			const total = path.length / SPEED;
			if (!resting) flown = Math.min(total + 1.6, flown + delta);
			// Slows down over the last stretch, then settles onto the window.
			const raw = Math.min(1, flown / total);
			const t = raw < 0.8 ? raw * 1.05 : 0.84 + 0.16 * (1 - Math.pow(1 - (raw - 0.8) / 0.2, 1.31));
			if (!resting) {
				const age = Math.max(0, flown - total) / 1.6;
				const tail = Math.min(0.26, 620 / path.length);
				drawTrail(
					context,
					path,
					{ from: Math.max(0, t - tail * (1 - age)), to: t, fade: true },
					color
				);
			}
			const landing = Math.max(0, (t - 0.9) / 0.1);
			const ease = landing * landing * (3 - 2 * landing);
			const pose = resting ? perch : blendPose(path.pose(t), { ...perch, ...path.point(t) }, ease);
			drawPlane(context, pose, size);
			if (!resting && flown >= total + 1.6) resting = true;
			if (resting && !still) loop.update({ enabled: false });
		};
		const loop = createFrameLoop(draw, {
			target: canvas,
			fps: 60,
			enabled: !still,
			rootMargin: '0px'
		});
		const settle = () => {
			color = getComputedStyle(canvas).color;
			const density = Math.min(2, devicePixelRatio || 1);
			canvas.width = Math.round(canvas.clientWidth * density);
			canvas.height = Math.round(canvas.clientHeight * density);
			plan(origin);
			draw(0, 0);
		};
		const resized = new ResizeObserver(settle);
		resized.observe(canvas);
		const startle = (event: PointerEvent) => {
			if (!resting || still) return;
			const box = canvas.getBoundingClientRect();
			if (
				Math.hypot(event.clientX - box.left - perch.x, event.clientY - box.top - perch.y) >
				size * 1.5
			)
				return;
			color = getComputedStyle(canvas).color;
			plan('perch');
			flown = 0;
			resting = false;
			loop.update({ enabled: true });
		};
		addEventListener('pointermove', startle, { passive: true });
		addEventListener('pointerdown', startle, { passive: true });
		return () => {
			loop.destroy();
			resized.disconnect();
			removeEventListener('pointermove', startle);
			removeEventListener('pointerdown', startle);
		};
	});
</script>

<canvas bind:this={canvas} aria-hidden="true"></canvas>

<style>
	canvas {
		position: absolute;
		z-index: -1;
		inset: 0;
		width: 100%;
		height: 100%;
		color: #b9552c;
		pointer-events: none;
	}
	:global(.dark) canvas {
		color: #f3dcc4;
	}
</style>
