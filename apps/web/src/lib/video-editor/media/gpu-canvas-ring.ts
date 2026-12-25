/**
 * Multi-buffered OffscreenCanvas ring for GPU export rendering.
 *
 * When an async hardware VideoEncoder holds 4 to 8 VideoFrames in flight,
 * redrawing a single GPU-backed OffscreenCanvas forces copy-on-write backing
 * texture allocations on every frame (measured ~3x slower on Vulkan/ANGLE).
 * Rotating across a small bounded ring lets the encoder finish consuming slot K
 * before slot K is drawn again.
 */

const BYTES_PER_PIXEL = 4;
/** Cap per-worker ring VRAM at ~64 MB at 1080p and ~128 MB at 4K. */
const MAX_RING_BYTES = 128 * 1024 * 1024;
const MAX_RING_SLOTS = 8;

export interface GpuCanvasSlot {
	readonly canvas: OffscreenCanvas;
	readonly context: OffscreenCanvasRenderingContext2D;
}

export class GpuCanvasRing {
	private readonly slots: GpuCanvasSlot[];
	private cursor = 0;

	constructor(width: number, height: number, desiredSlots: number, opaque = true) {
		const frameBytes = Math.max(1, width * height * BYTES_PER_PIXEL);
		const byMemory = Math.max(1, Math.floor(MAX_RING_BYTES / frameBytes));
		const count = Math.max(1, Math.min(MAX_RING_SLOTS, desiredSlots, byMemory));
		this.slots = Array.from({ length: count }, () => {
			const canvas = new OffscreenCanvas(width, height);
			const context = canvas.getContext('2d', opaque ? { alpha: false } : undefined);
			if (!context) throw new Error('Failed to create GPU export ring canvas context.');
			context.imageSmoothingEnabled = true;
			context.imageSmoothingQuality = 'high';
			return { canvas, context };
		});
	}

	get size(): number {
		return this.slots.length;
	}

	next(): GpuCanvasSlot {
		const slot = this.slots[this.cursor]!;
		this.cursor = (this.cursor + 1) % this.slots.length;
		return slot;
	}

	dispose(): void {
		for (const slot of this.slots) {
			slot.canvas.width = 0;
			slot.canvas.height = 0;
		}
		this.slots.length = 0;
	}
}
