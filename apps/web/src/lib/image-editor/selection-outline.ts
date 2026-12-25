import { pixelMaskBounds } from './selection';

const TILE_SIZE = 512;

/** Draws the dashed edge of selected pixels, in tiles so a large page needs no copy of itself. */
export function outlinePixels(
	canvas: HTMLCanvasElement,
	selection: { width: number; height: number; data: Uint8Array } | null | undefined
): void {
	const context = canvas.getContext('2d');
	if (!context) return;
	context.clearRect(0, 0, canvas.width, canvas.height);
	if (!selection) return;
	const bounds = pixelMaskBounds(selection.data, selection.width, selection.height);
	if (!bounds) return;
	const minX = Math.max(0, bounds.x);
	const minY = Math.max(0, bounds.y);
	const maxX = Math.min(selection.width, bounds.x + bounds.width);
	const maxY = Math.min(selection.height, bounds.y + bounds.height);
	for (let tileY = minY; tileY < maxY; tileY += TILE_SIZE) {
		for (let tileX = minX; tileX < maxX; tileX += TILE_SIZE) {
			const width = Math.min(TILE_SIZE, maxX - tileX);
			const height = Math.min(TILE_SIZE, maxY - tileY);
			const image = context.createImageData(width, height);
			let hasEdge = false;
			for (let localY = 0; localY < height; localY++) {
				const y = tileY + localY;
				const rowOffset = y * selection.width;
				for (let localX = 0; localX < width; localX++) {
					const x = tileX + localX;
					const index = rowOffset + x;
					if (!selection.data[index]) continue;
					const edge =
						x === 0 ||
						y === 0 ||
						x + 1 === selection.width ||
						y + 1 === selection.height ||
						!selection.data[index - 1] ||
						!selection.data[index + 1] ||
						!selection.data[index - selection.width] ||
						!selection.data[index + selection.width];
					if (!edge) continue;
					hasEdge = true;
					const offset = (localY * width + localX) * 4;
					const color = (x + y) % 8 < 4 ? 255 : 0;
					image.data[offset] = color;
					image.data[offset + 1] = color;
					image.data[offset + 2] = color;
					image.data[offset + 3] = 235;
				}
			}
			if (hasEdge) context.putImageData(image, tileX, tileY);
		}
	}
}
