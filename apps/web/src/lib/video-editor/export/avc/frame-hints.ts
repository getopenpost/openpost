/**
 * Per-macroblock damage and motion hints passed from damage tracking to an H.264 encoder.
 * Shared with the general encoder so macroblocks known to be unchanged can skip encoding directly.
 */
export interface FrameHints {
	/** One byte per macroblock in raster order; non-zero means unchanged from the previous frame. */
	unchanged: Uint8Array;
	/** Optional motion vector hints (dx, dy) in quarter-pel units, two int16 values per macroblock. */
	motion?: Int16Array;
}
