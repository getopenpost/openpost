/**
 * Lightweight header-only image dimension and animation inspection.
 *
 * Reads at most the first 256 KB of an image Blob to extract display dimensions
 * (including JPEG EXIF orientation even after large 64 KB APP1 + ICC blocks)
 * and determine whether the container can be animated, avoiding full-resolution
 * bitmap decodes and whole-file reads for static 12 MP photos.
 */

export const IMAGE_HEADER_BYTES = 262_144;

export interface ImageHeaderInfo {
	width: number;
	height: number;
	/** True when the container may contain multiple frames and needs ImageDecoder. */
	maybeAnimated: boolean;
}

function readUint16(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
	return littleEndian
		? bytes[offset]! | (bytes[offset + 1]! << 8)
		: (bytes[offset]! << 8) | bytes[offset + 1]!;
}

function readUint32(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
	return littleEndian
		? (bytes[offset]! |
				(bytes[offset + 1]! << 8) |
				(bytes[offset + 2]! << 16) |
				(bytes[offset + 3]! << 24)) >>>
				0
		: ((bytes[offset]! << 24) |
				(bytes[offset + 1]! << 16) |
				(bytes[offset + 2]! << 8) |
				bytes[offset + 3]!) >>>
				0;
}

function parseExifOrientation(bytes: Uint8Array, start: number, end: number): number {
	// Expect "Exif\0\0" followed by TIFF header ("II" or "MM").
	if (end - start < 14) return 1;
	if (
		bytes[start] !== 0x45 ||
		bytes[start + 1] !== 0x78 ||
		bytes[start + 2] !== 0x69 ||
		bytes[start + 3] !== 0x66 ||
		bytes[start + 4] !== 0x00 ||
		bytes[start + 5] !== 0x00
	) {
		return 1;
	}
	const tiff = start + 6;
	const littleEndian = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
	const bigEndian = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
	if (!littleEndian && !bigEndian) return 1;
	if (readUint16(bytes, tiff + 2, littleEndian) !== 42) return 1;
	const ifdOffset = readUint32(bytes, tiff + 4, littleEndian);
	const ifd = tiff + ifdOffset;
	if (ifd + 2 > end) return 1;
	const count = readUint16(bytes, ifd, littleEndian);
	for (let i = 0; i < count; i++) {
		const entry = ifd + 2 + i * 12;
		if (entry + 12 > end) break;
		const tag = readUint16(bytes, entry, littleEndian);
		if (tag === 0x0112) {
			return readUint16(bytes, entry + 8, littleEndian);
		}
	}
	return 1;
}

function parseJpeg(bytes: Uint8Array): ImageHeaderInfo | null {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	let offset = 2;
	let orientation = 1;
	while (offset + 4 <= bytes.length) {
		if (bytes[offset] !== 0xff) break;
		while (offset < bytes.length && bytes[offset] === 0xff) offset++;
		if (offset >= bytes.length) break;
		const marker = bytes[offset++]!;
		if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		if (offset + 2 > bytes.length) break;
		const length = readUint16(bytes, offset, false);
		if (length < 2 || offset + length > bytes.length) break;
		if (marker === 0xe1 && orientation === 1) {
			orientation = parseExifOrientation(bytes, offset + 2, offset + length);
		} else if (
			(marker >= 0xc0 && marker <= 0xc3) ||
			(marker >= 0xc5 && marker <= 0xc7) ||
			(marker >= 0xc9 && marker <= 0xcb) ||
			(marker >= 0xcd && marker <= 0xcf)
		) {
			if (offset + 7 > bytes.length) break;
			const rawHeight = readUint16(bytes, offset + 3, false);
			const rawWidth = readUint16(bytes, offset + 5, false);
			if (rawWidth > 0 && rawHeight > 0) {
				const swapped = orientation >= 5 && orientation <= 8;
				return {
					width: swapped ? rawHeight : rawWidth,
					height: swapped ? rawWidth : rawHeight,
					maybeAnimated: false
				};
			}
			return null;
		}
		offset += length;
	}
	return null;
}

function parsePng(bytes: Uint8Array): ImageHeaderInfo | null {
	if (
		bytes.length < 24 ||
		bytes[0] !== 0x89 ||
		bytes[1] !== 0x50 ||
		bytes[2] !== 0x4e ||
		bytes[3] !== 0x47 ||
		bytes[4] !== 0x0d ||
		bytes[5] !== 0x0a ||
		bytes[6] !== 0x1a ||
		bytes[7] !== 0x0a
	) {
		return null;
	}
	const width = readUint32(bytes, 16, false);
	const height = readUint32(bytes, 20, false);
	if (!(width > 0) || !(height > 0)) return null;
	// APNG must declare an acTL chunk before the first IDAT chunk.
	// If the bounded header slice ends before reaching IDAT without finding acTL,
	// we cannot rule out an acTL chunk after a large metadata block (e.g. iCCP),
	// so report maybeAnimated: true and let ImageDecoder decide.
	let offset = 8;
	let maybeAnimated = false;
	let sawIdat = false;
	while (offset + 8 <= bytes.length) {
		const chunkLength = readUint32(bytes, offset, false);
		const type = String.fromCharCode(
			bytes[offset + 4]!,
			bytes[offset + 5]!,
			bytes[offset + 6]!,
			bytes[offset + 7]!
		);
		if (type === 'acTL') {
			maybeAnimated = true;
			break;
		}
		if (type === 'IDAT') {
			sawIdat = true;
			break;
		}
		const next = offset + 12 + chunkLength;
		if (next <= offset) break;
		offset = next;
	}
	if (!maybeAnimated && !sawIdat) {
		maybeAnimated = true;
	}
	return { width, height, maybeAnimated };
}

function parseWebp(bytes: Uint8Array): ImageHeaderInfo | null {
	if (
		bytes.length < 30 ||
		bytes[0] !== 0x52 ||
		bytes[1] !== 0x49 ||
		bytes[2] !== 0x46 ||
		bytes[3] !== 0x46 ||
		bytes[8] !== 0x57 ||
		bytes[9] !== 0x45 ||
		bytes[10] !== 0x42 ||
		bytes[11] !== 0x50
	) {
		return null;
	}
	const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
	if (chunk === 'VP8X') {
		const flags = bytes[20]!;
		const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
		const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
		return width > 0 && height > 0 ? { width, height, maybeAnimated: (flags & 0x02) !== 0 } : null;
	}
	if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
		const width = readUint16(bytes, 26, true) & 0x3fff;
		const height = readUint16(bytes, 28, true) & 0x3fff;
		return width > 0 && height > 0 ? { width, height, maybeAnimated: false } : null;
	}
	if (chunk === 'VP8L' && bytes[20] === 0x2f) {
		const bits = readUint32(bytes, 21, true);
		const width = (bits & 0x3fff) + 1;
		const height = ((bits >>> 14) & 0x3fff) + 1;
		return width > 0 && height > 0 ? { width, height, maybeAnimated: false } : null;
	}
	return null;
}

export function parseImageHeaderBytes(bytes: Uint8Array): ImageHeaderInfo | null {
	return parseJpeg(bytes) ?? parsePng(bytes) ?? parseWebp(bytes);
}

export async function probeImageHeader(blob: Blob): Promise<ImageHeaderInfo | null> {
	const bytes = new Uint8Array(
		await blob.slice(0, Math.min(blob.size, IMAGE_HEADER_BYTES)).arrayBuffer()
	);
	return parseImageHeaderBytes(bytes);
}
