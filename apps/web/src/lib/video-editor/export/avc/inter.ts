/** H.264 motion compensation (8.4.2.2): quarter sample luma, eighth sample chroma. */
import { kernel } from './kernel/kernel.ts';
import { type Planes, planesAddress } from './picture.ts';

/**
 * Predict one luma block and its two chroma blocks. (x, y) is the luma position in the picture, the
 * size is 4, 8 or 16 each way, the vector is in quarter samples and (outX, outY) is the luma
 * position in `out`, which may be a one macroblock buffer.
 */
export function predictInter(
	ref: Planes,
	x: number,
	y: number,
	width: number,
	height: number,
	mvx: number,
	mvy: number,
	out: Planes,
	outX: number,
	outY: number
): void {
	kernel().predictInter(
		planesAddress(ref),
		x,
		y,
		width,
		height,
		mvx,
		mvy,
		planesAddress(out),
		outX,
		outY
	);
}
