/**
 * Pure EXIF reader for JPEG and WebP images.
 *
 * Extracts `orientation` (IFD0 tag 0x0112, 1..8) and `recordedAt` (from ExifIFD
 * DateTimeOriginal 0x9003, DateTimeDigitized 0x9004, or IFD0 DateTime 0x0132,
 * with OffsetTimeOriginal 0x9011 when present).
 */

export interface ImageExifMetadata {
	/** EXIF orientation 1..8 when present. 5..8 transpose width and height. */
	orientation?: number;
	/** ISO time the photo was taken, when present and valid. */
	recordedAt?: string;
}

const MAX_EXIF_READ_BYTES = 256 * 1024;
const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00] as const; // "Exif\0\0"

const TAG_ORIENTATION = 0x0112;
const TAG_DATE_TIME = 0x0132;
const TAG_EXIF_IFD_POINTER = 0x8769;
const TAG_DATE_TIME_ORIGINAL = 0x9003;
const TAG_DATE_TIME_DIGITIZED = 0x9004;
const TAG_OFFSET_TIME_ORIGINAL = 0x9011;
const TAG_OFFSET_TIME_DIGITIZED = 0x9012;
const TAG_OFFSET_TIME = 0x9010;

const TYPE_ASCII = 2;
const TYPE_SHORT = 3;
const TYPE_LONG = 4;

/** Read EXIF metadata from the head of a Blob/File without loading huge files into RAM. */
export async function readImageExif(blob: Blob): Promise<ImageExifMetadata> {
	const slice = blob.size > MAX_EXIF_READ_BYTES ? blob.slice(0, MAX_EXIF_READ_BYTES) : blob;
	const buffer = await slice.arrayBuffer();
	return parseImageExif(new Uint8Array(buffer));
}

/** Parse EXIF orientation and capture timestamp from raw JPEG or WebP bytes. */
export function parseImageExif(bytes: Uint8Array): ImageExifMetadata {
	if (bytes.length < 12) return {};
	const tiffSlice = findJpegExifTiff(bytes) ?? findWebpExifTiff(bytes);
	if (!tiffSlice) return {};
	return parseTiffExif(tiffSlice);
}

/** Whether an EXIF orientation swaps width and height (90 or 270 degree rotation). */
export function exifOrientationSwapsAxes(orientation: number | undefined): boolean {
	return orientation !== undefined && orientation >= 5 && orientation <= 8;
}

function findJpegExifTiff(bytes: Uint8Array): Uint8Array | null {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	let offset = 2;
	while (offset + 4 <= bytes.length) {
		if (bytes[offset] !== 0xff) break;
		while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
		if (offset >= bytes.length) break;
		const marker = bytes[offset]!;
		offset += 1;
		// SOS (0xDA) or EOI (0xD9) ends metadata segments.
		if (marker === 0xda || marker === 0xd9) break;
		// Standalone markers without length.
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
		if (offset + 2 > bytes.length) break;
		const segmentLength = (bytes[offset]! << 8) | bytes[offset + 1]!;
		if (segmentLength < 2) break;
		const payloadStart = offset + 2;
		const payloadEnd = Math.min(bytes.length, offset + segmentLength);
		if (marker === 0xe1 && payloadEnd - payloadStart > EXIF_HEADER.length) {
			let matches = true;
			for (let i = 0; i < EXIF_HEADER.length; i += 1) {
				if (bytes[payloadStart + i] !== EXIF_HEADER[i]) {
					matches = false;
					break;
				}
			}
			if (matches) return bytes.subarray(payloadStart + EXIF_HEADER.length, payloadEnd);
		}
		offset += segmentLength;
	}
	return null;
}

function findWebpExifTiff(bytes: Uint8Array): Uint8Array | null {
	// RIFF....WEBP
	if (
		bytes.length < 12 ||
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
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 12;
	while (offset + 8 <= bytes.length) {
		const isExif =
			bytes[offset] === 0x45 &&
			bytes[offset + 1] === 0x58 &&
			bytes[offset + 2] === 0x49 &&
			bytes[offset + 3] === 0x46;
		const chunkSize = view.getUint32(offset + 4, true);
		const payloadStart = offset + 8;
		const payloadEnd = Math.min(bytes.length, payloadStart + chunkSize);
		if (isExif && payloadEnd > payloadStart + 8) {
			const hasHeader = EXIF_HEADER.every((byte, index) => bytes[payloadStart + index] === byte);
			return bytes.subarray(
				hasHeader ? payloadStart + EXIF_HEADER.length : payloadStart,
				payloadEnd
			);
		}
		offset = payloadStart + chunkSize + (chunkSize % 2);
	}
	return null;
}

function parseTiffExif(tiff: Uint8Array): ImageExifMetadata {
	if (tiff.length < 8) return {};
	const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
	const littleEndian = tiff[0] === 0x49 && tiff[1] === 0x49;
	const bigEndian = tiff[0] === 0x4d && tiff[1] === 0x4d;
	if (!littleEndian && !bigEndian) return {};
	if (view.getUint16(2, littleEndian) !== 0x002a) return {};
	const ifd0Offset = view.getUint32(4, littleEndian);
	const ifd0 = readIfd(tiff, view, ifd0Offset, littleEndian);

	const result: ImageExifMetadata = {};
	const orientation = ifd0.shorts.get(TAG_ORIENTATION);
	if (orientation !== undefined && orientation >= 1 && orientation <= 8) {
		result.orientation = orientation;
	}

	const exifOffset = ifd0.longs.get(TAG_EXIF_IFD_POINTER);
	const exifIfd = exifOffset !== undefined ? readIfd(tiff, view, exifOffset, littleEndian) : null;

	const rawDate =
		exifIfd?.strings.get(TAG_DATE_TIME_ORIGINAL) ??
		exifIfd?.strings.get(TAG_DATE_TIME_DIGITIZED) ??
		ifd0.strings.get(TAG_DATE_TIME);
	const rawOffset =
		exifIfd?.strings.get(TAG_OFFSET_TIME_ORIGINAL) ??
		exifIfd?.strings.get(TAG_OFFSET_TIME_DIGITIZED) ??
		exifIfd?.strings.get(TAG_OFFSET_TIME);
	if (rawDate) {
		const parsed = parseExifDateString(rawDate, rawOffset);
		if (parsed !== undefined) result.recordedAt = parsed;
	}
	return result;
}

interface ParsedIfd {
	shorts: Map<number, number>;
	longs: Map<number, number>;
	strings: Map<number, string>;
}

function readIfd(
	tiff: Uint8Array,
	view: DataView,
	offset: number,
	littleEndian: boolean
): ParsedIfd {
	const shorts = new Map<number, number>();
	const longs = new Map<number, number>();
	const strings = new Map<number, string>();
	if (offset < 8 || offset + 2 > tiff.length) return { shorts, longs, strings };
	const count = Math.min(256, view.getUint16(offset, littleEndian));
	for (let i = 0; i < count; i += 1) {
		const entry = offset + 2 + i * 12;
		if (entry + 12 > tiff.length) break;
		const tag = view.getUint16(entry, littleEndian);
		const type = view.getUint16(entry + 2, littleEndian);
		const valueCount = view.getUint32(entry + 4, littleEndian);
		if (type === TYPE_SHORT && valueCount >= 1) {
			shorts.set(tag, view.getUint16(entry + 8, littleEndian));
		} else if (type === TYPE_LONG && valueCount >= 1) {
			longs.set(tag, view.getUint32(entry + 8, littleEndian));
		} else if (type === TYPE_ASCII && valueCount > 0 && valueCount <= 64) {
			const dataOffset = valueCount <= 4 ? entry + 8 : view.getUint32(entry + 8, littleEndian);
			if (dataOffset >= 0 && dataOffset + valueCount <= tiff.length) {
				let text = '';
				for (let j = 0; j < valueCount; j += 1) {
					const code = tiff[dataOffset + j]!;
					if (code === 0) break;
					text += String.fromCharCode(code);
				}
				strings.set(tag, text.trim());
			}
		}
	}
	return { shorts, longs, strings };
}

/**
 * ISO time from "YYYY:MM:DD HH:MM:SS" with an optional "+HH:MM" / "-HH:MM" / "Z"
 * offset. Cameras without an offset write their own clock, so that time is read
 * in the viewer's time zone and shows as the camera did.
 */
export function parseExifDateString(raw: string, offset?: string): string | undefined {
	const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(raw.trim());
	if (!match) return undefined;
	const [, year, month, day, hour, minute, second] = match;
	const tz = offset && /^([+-]\d{2}:\d{2}|Z)$/i.test(offset.trim()) ? offset.trim() : '';
	const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}${tz}`;
	const ms = Date.parse(iso);
	// Clocks that were never set say 1970 or earlier.
	return Number.isFinite(ms) && Number(year) > 1971 ? new Date(ms).toISOString() : undefined;
}
