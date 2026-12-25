import { describe, expect, it } from 'vitest';
import { exifOrientationSwapsAxes, parseExifDateString, parseImageExif } from './exif';

/** Build a minimal synthetic JPEG containing an APP1 EXIF segment for testing. */
function buildSyntheticExifJpeg(options: {
	littleEndian?: boolean;
	orientation?: number;
	dateTimeOriginal?: string;
	offsetTimeOriginal?: string;
}): Uint8Array {
	const le = options.littleEndian ?? true;
	const buf = new ArrayBuffer(512);
	const view = new DataView(buf);
	const bytes = new Uint8Array(buf);

	// Build TIFF payload starting at tiffStart = 0 inside a temporary buffer.
	const tiffBuf = new ArrayBuffer(256);
	const tv = new DataView(tiffBuf);
	const tb = new Uint8Array(tiffBuf);

	// Header: II or MM, 0x002A, IFD0 offset = 8
	tb[0] = le ? 0x49 : 0x4d;
	tb[1] = le ? 0x49 : 0x4d;
	tv.setUint16(2, 0x002a, le);
	tv.setUint32(4, 8, le);

	const ifd0Entries: Array<() => void> = [];
	const exifIfdOffset = 8 + 2 + 2 * 12 + 4; // room for 2 IFD0 entries + next-IFD pointer
	let stringCursor = 160;

	const writeAscii = (text: string) => {
		const offset = stringCursor;
		for (let i = 0; i < text.length; i += 1) tb[stringCursor++] = text.charCodeAt(i);
		tb[stringCursor++] = 0;
		return { offset, length: text.length + 1 };
	};

	let entryOffset = 10;
	let ifd0Count = 0;
	if (options.orientation !== undefined) {
		ifd0Count += 1;
		const at = entryOffset;
		entryOffset += 12;
		ifd0Entries.push(() => {
			tv.setUint16(at, 0x0112, le);
			tv.setUint16(at + 2, 3, le); // SHORT
			tv.setUint32(at + 4, 1, le);
			tv.setUint16(at + 8, options.orientation!, le);
		});
	}
	if (options.dateTimeOriginal || options.offsetTimeOriginal) {
		ifd0Count += 1;
		const at = entryOffset;
		entryOffset += 12;
		ifd0Entries.push(() => {
			tv.setUint16(at, 0x8769, le);
			tv.setUint16(at + 2, 4, le); // LONG
			tv.setUint32(at + 4, 1, le);
			tv.setUint32(at + 8, exifIfdOffset, le);
		});
	}
	tv.setUint16(8, ifd0Count, le);
	for (const write of ifd0Entries) write();

	let exifCount = 0;
	let exifEntry = exifIfdOffset + 2;
	if (options.dateTimeOriginal) {
		exifCount += 1;
		const { offset, length } = writeAscii(options.dateTimeOriginal);
		tv.setUint16(exifEntry, 0x9003, le);
		tv.setUint16(exifEntry + 2, 2, le); // ASCII
		tv.setUint32(exifEntry + 4, length, le);
		tv.setUint32(exifEntry + 8, offset, le);
		exifEntry += 12;
	}
	if (options.offsetTimeOriginal) {
		exifCount += 1;
		const { offset, length } = writeAscii(options.offsetTimeOriginal);
		tv.setUint16(exifEntry, 0x9011, le);
		tv.setUint16(exifEntry + 2, 2, le); // ASCII
		tv.setUint32(exifEntry + 4, length, le);
		tv.setUint32(exifEntry + 8, offset, le);
		exifEntry += 12;
	}
	tv.setUint16(exifIfdOffset, exifCount, le);

	const tiffLength = stringCursor;
	const app1Length = 2 + 6 + tiffLength;

	let cursor = 0;
	bytes[cursor++] = 0xff;
	bytes[cursor++] = 0xd8; // SOI
	bytes[cursor++] = 0xff;
	bytes[cursor++] = 0xe1; // APP1
	view.setUint16(cursor, app1Length, false);
	cursor += 2;
	bytes.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], cursor);
	cursor += 6;
	bytes.set(tb.subarray(0, tiffLength), cursor);
	cursor += tiffLength;
	bytes[cursor++] = 0xff;
	bytes[cursor++] = 0xd9; // EOI
	return bytes.subarray(0, cursor);
}

describe('EXIF metadata parser', () => {
	it('reads orientation and DateTimeOriginal from little-endian and big-endian JPEGs', () => {
		const leBytes = buildSyntheticExifJpeg({
			littleEndian: true,
			orientation: 6,
			dateTimeOriginal: '2026:07:14 15:30:45',
			offsetTimeOriginal: '+02:00'
		});
		const leParsed = parseImageExif(leBytes);
		expect(leParsed.orientation).toBe(6);
		expect(exifOrientationSwapsAxes(leParsed.orientation)).toBe(true);
		expect(leParsed.recordedAt).toBe('2026-07-14T13:30:45.000Z');

		const beBytes = buildSyntheticExifJpeg({
			littleEndian: false,
			orientation: 3,
			dateTimeOriginal: '2025:12:01 08:00:00'
		});
		const beParsed = parseImageExif(beBytes);
		expect(beParsed.orientation).toBe(3);
		expect(exifOrientationSwapsAxes(beParsed.orientation)).toBe(false);
		// Without an offset the camera clock is local time.
		expect(beParsed.recordedAt).toBe(new Date(2025, 11, 1, 8, 0, 0).toISOString());
	});

	it('handles invalid or missing EXIF safely', () => {
		expect(parseImageExif(new Uint8Array([0, 1, 2]))).toEqual({});
		expect(parseExifDateString('not-a-date')).toBeUndefined();
		expect(parseExifDateString('1970:01:01 00:00:00')).toBeUndefined();
		expect(exifOrientationSwapsAxes(1)).toBe(false);
		expect(exifOrientationSwapsAxes(8)).toBe(true);
	});
});
