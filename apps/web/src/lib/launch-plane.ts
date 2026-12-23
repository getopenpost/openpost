import { browser } from '$app/env';
import { createPath, drawPlane, drawTrail } from '@openpost/ui/plane';

const FLIGHT_MS = 1500;
const TRAIL = 0.42;
let stop: (() => void) | undefined;

/**
 * Sends a paper plane off from a post that is live everywhere. It flies above the page without
 * taking input, and any press or key ends it.
 */
export function launchPlane(from?: DOMRect): void {
	if (!browser || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
	stop?.();
	const { innerWidth: width, innerHeight: height } = window;
	const canvas = document.createElement('canvas');
	const context = canvas.getContext('2d');
	if (!context) return;
	const scale = Math.min(2, devicePixelRatio);
	canvas.width = width * scale;
	canvas.height = height * scale;
	canvas.ariaHidden = 'true';
	canvas.style.cssText =
		'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:300';
	document.body.append(canvas);
	context.scale(scale, scale);

	const x = from?.width ? from.left + from.width / 2 : width / 2;
	const y = from?.width ? from.top + from.height / 2 : height * 0.8;
	// Head for the open side of the screen: dive and pull up from a button near the top, climb from
	// one near the bottom.
	const side = x > width / 2 ? -1 : 1;
	const reach = Math.min(width * 0.7, 900);
	const high = y < height * 0.45;
	const at = (across: number, up: number, s: number) => ({
		x: x + side * reach * across,
		y: y - height * up,
		s
	});
	const path = createPath(
		high
			? [
					at(0, 0, 0.55),
					at(0.24, -0.24, 0.9),
					at(0.5, -0.36, 1.3),
					at(0.78, -0.2, 0.95),
					{ ...at(0.95, 0, 0.5), y: -60 }
				]
			: [
					at(0, 0, 0.55),
					at(0.35, 0.08, 0.95),
					at(0.6, 0.3, 1.25),
					at(0.4, 0.56, 0.9),
					{ ...at(0.05, 0, 0.5), y: -60 }
				],
		260
	);
	const ink = getComputedStyle(document.documentElement).getPropertyValue('--action-focal');
	const began = performance.now();
	let frame = requestAnimationFrame(function draw(now) {
		const elapsed = Math.max(0, now - began) / FLIGHT_MS;
		// The trail keeps moving after the plane has left, until its last dash has gone.
		const head = elapsed ** 1.35;
		context.clearRect(0, 0, width, height);
		drawTrail(
			context,
			path,
			{ from: Math.max(0, head - TRAIL), to: Math.min(1, head - 0.03), fade: true },
			ink
		);
		if (head < 1) drawPlane(context, path.pose(head), 26);
		if (head - TRAIL < 1) frame = requestAnimationFrame(draw);
		else stop?.();
	});
	const skip = () => stop?.();
	addEventListener('pointerdown', skip, true);
	addEventListener('keydown', skip, true);
	stop = () => {
		removeEventListener('pointerdown', skip, true);
		removeEventListener('keydown', skip, true);
		cancelAnimationFrame(frame);
		canvas.remove();
		stop = undefined;
	};
}
