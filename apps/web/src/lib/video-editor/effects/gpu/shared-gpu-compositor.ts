/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-chained-type-assertions, anti-slop/no-known-value-widening -- Shared compositor wraps browser-owned WebGL canvas */
import { createGpuCompositor, type GpuCompositor } from './compositor';

type SharedCanvas = HTMLCanvasElement | OffscreenCanvas;

let sharedCanvas: SharedCanvas | null = null;
let sharedCompositor: GpuCompositor | null = null;
let contextLostListener: ((event: Event) => void) | null = null;
let refCount = 0;

function isContextLost(canvas: SharedCanvas): boolean {
	try {
		const gl = (canvas as HTMLCanvasElement).getContext('webgl2') as WebGL2RenderingContext | null;
		return gl?.isContextLost?.() === true;
	} catch {
		return false;
	}
}

function createShared(): { compositor: GpuCompositor; canvas: SharedCanvas } | null {
	const canvas: SharedCanvas =
		typeof OffscreenCanvas === 'function'
			? new OffscreenCanvas(1, 1)
			: (() => {
					const c = document.createElement('canvas');
					c.width = 1;
					c.height = 1;
					return c;
				})();
	const compositor = createGpuCompositor(canvas);
	if (!compositor) return null;
	sharedCanvas = canvas;
	sharedCompositor = compositor;
	contextLostListener = (event: Event) => {
		event.preventDefault();
		sharedCompositor = null;
		sharedCanvas = null;
		contextLostListener = null;
	};
	canvas.addEventListener('webglcontextlost', contextLostListener);
	return { compositor, canvas };
}

export function acquireSharedGpuCompositor(): {
	compositor: GpuCompositor;
	canvas: SharedCanvas;
} | null {
	if (sharedCompositor && sharedCanvas) {
		const gl = (sharedCompositor as unknown as { gl?: WebGL2RenderingContext }).gl;
		if (gl && gl.isContextLost?.()) {
			if (sharedCanvas && contextLostListener) {
				sharedCanvas.removeEventListener('webglcontextlost', contextLostListener);
			}
			sharedCompositor.dispose();
			sharedCompositor = null;
			sharedCanvas = null;
			contextLostListener = null;
		} else if (sharedCompositor) {
			refCount++;
			return { compositor: sharedCompositor, canvas: sharedCanvas };
		}
	}
	const created = createShared();
	if (!created) return null;
	refCount++;
	return created;
}

/**
 * The compositor to draw with now. Whoever keeps one for long asks before drawing: when the
 * browser took the graphics context away, this returns a new one in place of the dead one.
 */
export function liveSharedGpuCompositor<
	T extends NonNullable<ReturnType<typeof acquireSharedGpuCompositor>>
>(held: T): T | NonNullable<ReturnType<typeof acquireSharedGpuCompositor>> {
	if (!isContextLost(held.canvas)) return held;
	const next = acquireSharedGpuCompositor();
	if (!next) return held;
	// The caller already counts as one user.
	releaseSharedGpuCompositor();
	return next;
}

export function releaseSharedGpuCompositor(): void {
	// The shared compositor stays alive at zero references so compiled programs
	// and pooled textures are reused by the next caller.
	refCount = Math.max(0, refCount - 1);
}
