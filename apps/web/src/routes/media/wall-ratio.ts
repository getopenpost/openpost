/**
 * Width over height for a tile on the Media wall. Rows share one height, so
 * extreme shapes are cropped a little instead of taking a whole row or becoming
 * a sliver. Files without a picture are square.
 */
export function wallRatio(width?: number | null, height?: number | null): number {
	if (!width || !height) return 1;
	return Math.min(2.2, Math.max(0.7, width / height));
}
