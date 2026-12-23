/** Bringing the colours of decoded frames to those of the encoded picture. */

/** The YUV values of a frame. */
export interface FrameColours {
	matrix: 'bt709' | 'bt601';
	/** 0 to 255 instead of 16 to 235. */
	fullRange: boolean;
}

export const PICTURE_COLOURS: FrameColours = { matrix: 'bt709', fullRange: false };

/** Luma weights of red and blue. */
export const LUMA_WEIGHTS = {
	bt709: [0.2126, 0.0722],
	bt601: [0.299, 0.114]
} as const satisfies Record<FrameColours['matrix'], readonly [number, number]>;

const MATRICES: ReadonlyMap<string, FrameColours['matrix']> = new Map([
	['bt709', 'bt709'],
	['smpte170m', 'bt601'],
	['bt470bg', 'bt601']
]);
/** Transfer curves the canvas takes for its own, and those close enough to BT.709's to be one. */
const PLAIN_TRANSFERS: ReadonlySet<string | null> = new Set([
	'bt709',
	'smpte170m',
	'iec61966-2-1',
	null
]);
/** The canvas draws these like BT.709's. It converts others. */
const PLAIN_PRIMARIES: ReadonlySet<string | null> = new Set(['bt709', 'smpte170m', null]);

const UNIT = 1 << 15;
const changes = new Map<string, Int16Array<ArrayBuffer>>();

/**
 * Undefined when more than a matrix is needed to show them. Frames that do not say count as
 * BT.601, like in the canvas.
 */
export function frameColours(space: VideoColorSpaceInit): FrameColours | undefined {
	const matrix = MATRICES.get(space.matrix ?? 'smpte170m');
	if (
		!matrix ||
		!PLAIN_TRANSFERS.has(space.transfer ?? null) ||
		!PLAIN_PRIMARIES.has(space.primaries ?? null)
	)
		return undefined;
	return { matrix, fullRange: space.fullRange === true };
}

/** What `recolourPlanes` has to do for the encoded picture. Null for nothing. */
export function colourChange({ matrix, fullRange }: FrameColours): Int16Array<ArrayBuffer> | null {
	if (matrix === PICTURE_COLOURS.matrix && !fullRange) return null;
	const key = `${matrix} ${fullRange}`;
	let change = changes.get(key);
	if (!change) {
		change = matrixChange(LUMA_WEIGHTS[matrix], LUMA_WEIGHTS[PICTURE_COLOURS.matrix], fullRange);
		changes.set(key, change);
	}
	return change;
}

function matrixChange(
	from: readonly [number, number],
	to: readonly [number, number],
	full: boolean
): Int16Array<ArrayBuffer> {
	const lumaScale = full ? 219 / 255 : 1;
	const chromaScale = full ? 224 / 255 : 1;
	/** Y, Cb and Cr of the target for one unit of Cb or Cr, all from 0 to 1. */
	const response = (cb: number, cr: number): [number, number, number] => {
		const red = 2 * (1 - from[0]) * cr;
		const blue = 2 * (1 - from[1]) * cb;
		const green = -(from[0] * red + from[1] * blue) / (1 - from[0] - from[1]);
		const luma = to[0] * red + (1 - to[0] - to[1]) * green + to[1] * blue;
		return [luma, (blue - luma) / (2 * (1 - to[1])), (red - luma) / (2 * (1 - to[0]))];
	};
	const ofCb = response(1, 0);
	const ofCr = response(0, 1);
	// Chroma has 224 steps for what luma has 219 for, or 255 each.
	const intoLuma = full ? lumaScale : 219 / 224;
	const share = (value: number): number =>
		Math.max(-UNIT, Math.min(UNIT - 1, Math.round(value * UNIT)));
	return Int16Array.of(
		share(lumaScale - 1),
		share(ofCb[0] * intoLuma),
		share(ofCr[0] * intoLuma),
		Math.round((16 - (full ? 0 : 16 * lumaScale)) * 64),
		share(ofCb[1] * chromaScale - 1),
		share(ofCr[1] * chromaScale),
		share(ofCr[2] * chromaScale - 1),
		share(ofCb[2] * chromaScale)
	);
}
