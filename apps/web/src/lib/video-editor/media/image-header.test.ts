import { describe, expect, it, vi } from 'vitest';
import { parseImageHeaderBytes, probeImageHeader } from './image-header';

function buildJpeg(width: number, height: number, orientation?: number): Uint8Array {
	const parts: number[] = [0xff, 0xd8];
	if (orientation !== undefined) {
		// Minimal APP1 EXIF with little-endian TIFF + 1 IFD entry (tag 0x0112 Orientation).
		const exif = [
			0x45,
			0x78,
			0x69,
			0x66,
			0x00,
			0x00, // Exif\0\0
			0x49,
			0x49,
			0x2a,
			0x00,
			0x08,
			0x00,
			0x00,
			0x00, // II, 42, IFD offset 8
			0x01,
			0x00, // 1 entry
			0x12,
			0x01,
			0x03,
			0x00,
			0x01,
			0x00,
			0x00,
			0x00,
			orientation & 0xff,
			0x00,
			0x00,
			0x00
		];
		const appLen = exif.length + 2;
		parts.push(0xff, 0xe1, (appLen >> 8) & 0xff, appLen & 0xff, ...exif);
	}
	// SOF0 marker with 8-bit precision, height, width.
	parts.push(
		0xff,
		0xc0,
		0x00,
		0x0b,
		0x08,
		(height >> 8) & 0xff,
		height & 0xff,
		(width >> 8) & 0xff,
		width & 0xff,
		0x01,
		0x01,
		0x11,
		0x00
	);
	parts.push(0xff, 0xd9);
	return new Uint8Array(parts);
}

function buildPng(width: number, height: number, animated: boolean): Uint8Array {
	const chunk = (type: string, data: number[]): number[] => {
		const len = data.length;
		return [
			(len >>> 24) & 0xff,
			(len >>> 16) & 0xff,
			(len >>> 8) & 0xff,
			len & 0xff,
			type.charCodeAt(0),
			type.charCodeAt(1),
			type.charCodeAt(2),
			type.charCodeAt(3),
			...data,
			0,
			0,
			0,
			0 // CRC placeholder
		];
	};
	const ihdr = [
		(width >>> 24) & 0xff,
		(width >>> 16) & 0xff,
		(width >>> 8) & 0xff,
		width & 0xff,
		(height >>> 24) & 0xff,
		(height >>> 16) & 0xff,
		(height >>> 8) & 0xff,
		height & 0xff,
		8,
		2,
		0,
		0,
		0
	];
	return new Uint8Array([
		0x89,
		0x50,
		0x4e,
		0x47,
		0x0d,
		0x0a,
		0x1a,
		0x0a,
		...chunk('IHDR', ihdr),
		...(animated ? chunk('acTL', [0, 0, 0, 2, 0, 0, 0, 0]) : []),
		...chunk('IDAT', [0x00])
	]);
}

function buildWebpVp8x(width: number, height: number, animated: boolean): Uint8Array {
	const w = width - 1;
	const h = height - 1;
	return new Uint8Array([
		0x52,
		0x49,
		0x46,
		0x46,
		0x1a,
		0x00,
		0x00,
		0x00,
		0x57,
		0x45,
		0x42,
		0x50,
		0x56,
		0x50,
		0x38,
		0x58,
		0x0a,
		0x00,
		0x00,
		0x00,
		animated ? 0x02 : 0x00,
		0x00,
		0x00,
		0x00,
		w & 0xff,
		(w >> 8) & 0xff,
		(w >> 16) & 0xff,
		h & 0xff,
		(h >> 8) & 0xff,
		(h >> 16) & 0xff
	]);
}

describe('image-header parser', () => {
	it('reads JPEG dimensions and applies EXIF orientation swaps without animation checks', () => {
		expect(parseImageHeaderBytes(buildJpeg(4000, 3000))).toEqual({
			width: 4000,
			height: 3000,
			maybeAnimated: false
		});
		expect(parseImageHeaderBytes(buildJpeg(4000, 3000, 6))).toEqual({
			width: 3000,
			height: 4000,
			maybeAnimated: false
		});
	});

	it('distinguishes static PNG and WebP from animated APNG and WebP', () => {
		expect(parseImageHeaderBytes(buildPng(1920, 1080, false))).toEqual({
			width: 1920,
			height: 1080,
			maybeAnimated: false
		});
		expect(parseImageHeaderBytes(buildPng(1920, 1080, true))).toEqual({
			width: 1920,
			height: 1080,
			maybeAnimated: true
		});
		expect(parseImageHeaderBytes(buildWebpVp8x(800, 600, false))).toEqual({
			width: 800,
			height: 600,
			maybeAnimated: false
		});
		expect(parseImageHeaderBytes(buildWebpVp8x(800, 600, true))).toEqual({
			width: 800,
			height: 600,
			maybeAnimated: true
		});
	});

	it('reads only the bounded header slice instead of the whole multi-megabyte photo', async () => {
		const header = new Uint8Array(buildJpeg(4000, 3000));
		const body = new Uint8Array(512 * 1024);
		const blob = new Blob([header, body], { type: 'image/jpeg' });
		const sliceSpy = vi.spyOn(blob, 'slice');

		const info = await probeImageHeader(blob);
		expect(info).toEqual({ width: 4000, height: 3000, maybeAnimated: false });
		expect(sliceSpy).toHaveBeenCalledTimes(1);
		expect(sliceSpy).toHaveBeenCalledWith(0, 65_536);
	});
});
