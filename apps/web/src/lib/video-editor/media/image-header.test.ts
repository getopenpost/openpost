import { describe, expect, it, vi } from 'vitest';
import {
	IMAGE_HEADER_BYTES,
	parseImageHeaderBytes,
	probeImageHeader,
	probeImageHeaderWithExif
} from './image-header';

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

function buildPng(
	width: number,
	height: number,
	animated: boolean,
	iccpPayloadBytes = 0
): Uint8Array<ArrayBuffer> {
	const chunks: Uint8Array[] = [];
	const pushChunk = (type: string, data: Uint8Array): void => {
		const len = data.length;
		const out = new Uint8Array(12 + len);
		out[0] = (len >>> 24) & 0xff;
		out[1] = (len >>> 16) & 0xff;
		out[2] = (len >>> 8) & 0xff;
		out[3] = len & 0xff;
		out[4] = type.charCodeAt(0);
		out[5] = type.charCodeAt(1);
		out[6] = type.charCodeAt(2);
		out[7] = type.charCodeAt(3);
		out.set(data, 8);
		chunks.push(out);
	};
	const ihdr = new Uint8Array([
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
	]);
	chunks.push(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
	pushChunk('IHDR', ihdr);
	if (iccpPayloadBytes > 0) {
		pushChunk('iCCP', new Uint8Array(iccpPayloadBytes));
	}
	if (animated) {
		pushChunk('acTL', new Uint8Array([0, 0, 0, 2, 0, 0, 0, 0]));
	}
	pushChunk('IDAT', new Uint8Array([0x00]));
	const total = chunks.reduce((sum, part) => sum + part.length, 0);
	const merged = new Uint8Array(new ArrayBuffer(total));
	let offset = 0;
	for (const part of chunks) {
		merged.set(part, offset);
		offset += part.length;
	}
	return merged;
}

function buildPhoneJpegWithLargeApp1AndIcc(
	width: number,
	height: number,
	orientation: number,
	iccPayloadBytes: number
): Uint8Array<ArrayBuffer> {
	// Full 64 KB APP1 (EXIF header + preview padding) + ICC APP2 segment before SOF0.
	const app1Length = 65_533;
	const app1Payload = new Uint8Array(app1Length - 2);
	app1Payload.set([
		0x45,
		0x78,
		0x69,
		0x66,
		0x00,
		0x00,
		0x49,
		0x49,
		0x2a,
		0x00,
		0x08,
		0x00,
		0x00,
		0x00,
		0x01,
		0x00,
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
	]);
	const app2Length = iccPayloadBytes + 2;
	const total = 2 + 4 + app1Payload.length + 4 + iccPayloadBytes + 13 + 2;
	const out = new Uint8Array(new ArrayBuffer(total));
	let offset = 0;
	out[offset++] = 0xff;
	out[offset++] = 0xd8;
	out[offset++] = 0xff;
	out[offset++] = 0xe1;
	out[offset++] = (app1Length >> 8) & 0xff;
	out[offset++] = app1Length & 0xff;
	out.set(app1Payload, offset);
	offset += app1Payload.length;
	out[offset++] = 0xff;
	out[offset++] = 0xe2;
	out[offset++] = (app2Length >> 8) & 0xff;
	out[offset++] = app2Length & 0xff;
	offset += iccPayloadBytes;
	out.set(
		[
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
			0x00,
			0xff,
			0xd9
		],
		offset
	);
	return out;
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

	it('reads phone JPEGs with a full 64 KB APP1 EXIF block plus an ICC segment', async () => {
		const jpeg = buildPhoneJpegWithLargeApp1AndIcc(4032, 3024, 6, 32_768);
		expect(jpeg.byteLength).toBeGreaterThan(96_000);
		const info = await probeImageHeader(new Blob([jpeg], { type: 'image/jpeg' }));
		expect(info).toEqual({ width: 3024, height: 4032, maybeAnimated: false });
	});

	it('treats PNGs with a large iCCP chunk before acTL (or truncated before IDAT) as maybeAnimated', async () => {
		// Large iCCP pushing acTL beyond 64 KB but still within 256 KB.
		const largeIccpApng = buildPng(1920, 1080, true, 120_000);
		expect(await probeImageHeader(new Blob([largeIccpApng], { type: 'image/png' }))).toEqual({
			width: 1920,
			height: 1080,
			maybeAnimated: true
		});

		// Huge iCCP pushing both acTL and IDAT past the 256 KB slice: scan ends before IDAT -> maybeAnimated: true.
		const hugeIccpApng = buildPng(1920, 1080, true, 300_000);
		expect(await probeImageHeader(new Blob([hugeIccpApng], { type: 'image/png' }))).toEqual({
			width: 1920,
			height: 1080,
			maybeAnimated: true
		});
	});

	it('reads dimensions, EXIF orientation, and capture date from a single 256 KB slice', async () => {
		const dateStr = '2026:07:14 15:30:45';
		const offsetStr = '+02:00';
		// Build a JPEG with APP1 EXIF containing Orientation=6 + ExifIFD DateTimeOriginal + OffsetTimeOriginal.
		const tiff = new Uint8Array(220);
		const tv = new DataView(tiff.buffer);
		tiff[0] = 0x49;
		tiff[1] = 0x49;
		tv.setUint16(2, 0x002a, true);
		tv.setUint32(4, 8, true);
		tv.setUint16(8, 2, true); // 2 IFD0 entries
		// Entry 0: Orientation = 6
		tv.setUint16(10, 0x0112, true);
		tv.setUint16(12, 3, true);
		tv.setUint32(14, 1, true);
		tv.setUint16(18, 6, true);
		// Entry 1: ExifIFD pointer = 40
		const exifIfd = 40;
		tv.setUint16(22, 0x8769, true);
		tv.setUint16(24, 4, true);
		tv.setUint32(26, 1, true);
		tv.setUint32(30, exifIfd, true);
		// ExifIFD: 2 entries
		tv.setUint16(exifIfd, 2, true);
		const dateOffset = 100;
		for (let i = 0; i < dateStr.length; i++) tiff[dateOffset + i] = dateStr.charCodeAt(i);
		tv.setUint16(exifIfd + 2, 0x9003, true);
		tv.setUint16(exifIfd + 4, 2, true);
		tv.setUint32(exifIfd + 6, dateStr.length + 1, true);
		tv.setUint32(exifIfd + 10, dateOffset, true);
		const tzOffset = 140;
		for (let i = 0; i < offsetStr.length; i++) tiff[tzOffset + i] = offsetStr.charCodeAt(i);
		tv.setUint16(exifIfd + 14, 0x9011, true);
		tv.setUint16(exifIfd + 16, 2, true);
		tv.setUint32(exifIfd + 18, offsetStr.length + 1, true);
		tv.setUint32(exifIfd + 22, tzOffset, true);

		const app1Len = 2 + 6 + tiff.length;
		const head = new Uint8Array(2 + 2 + app1Len + 13 + 2);
		let o = 0;
		head[o++] = 0xff;
		head[o++] = 0xd8;
		head[o++] = 0xff;
		head[o++] = 0xe1;
		head[o++] = (app1Len >> 8) & 0xff;
		head[o++] = app1Len & 0xff;
		head.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], o);
		o += 6;
		head.set(tiff, o);
		o += tiff.length;
		head.set(
			[0xff, 0xc0, 0x00, 0x0b, 0x08, 0x0b, 0xb8, 0x0f, 0xa0, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9],
			o
		);

		const blob = new Blob([head, new Uint8Array(512 * 1024)], { type: 'image/jpeg' });
		const sliceSpy = vi.spyOn(blob, 'slice');
		const probed = await probeImageHeaderWithExif(blob);
		expect(probed.header).toEqual({ width: 3000, height: 4000, maybeAnimated: false });
		expect(probed.exif.orientation).toBe(6);
		expect(probed.exif.recordedAt).toBe('2026-07-14T13:30:45.000Z');
		expect(sliceSpy).toHaveBeenCalledTimes(1);
		expect(sliceSpy).toHaveBeenCalledWith(0, IMAGE_HEADER_BYTES);
	});

	it('reads only the bounded 256 KB header slice instead of the whole multi-megabyte photo', async () => {
		const header = new Uint8Array(buildJpeg(4000, 3000));
		const body = new Uint8Array(512 * 1024);
		const blob = new Blob([header, body], { type: 'image/jpeg' });
		const sliceSpy = vi.spyOn(blob, 'slice');

		const info = await probeImageHeader(blob);
		expect(info).toEqual({ width: 4000, height: 3000, maybeAnimated: false });
		expect(sliceSpy).toHaveBeenCalledTimes(1);
		expect(sliceSpy).toHaveBeenCalledWith(0, IMAGE_HEADER_BYTES);
	});
});
