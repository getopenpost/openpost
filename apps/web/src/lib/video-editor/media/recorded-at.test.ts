import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { filterAndSortMedia } from './library-view';
import { readRecordedAt } from './recorded-at';

function box(type: string, ...parts: Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
	const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
	const bytes = new Uint8Array(size);
	new DataView(bytes.buffer).setUint32(0, size);
	bytes.set(new TextEncoder().encode(type), 4);
	let at = 8;
	for (const part of parts) {
		bytes.set(part, at);
		at += part.length;
	}
	return bytes;
}

/** `seconds` counts from 1904, as the file format does. */
function movie(seconds: number, version: 0 | 1 = 0): Blob {
	const header = new Uint8Array(100);
	const view = new DataView(header.buffer);
	view.setUint8(0, version);
	if (version === 1) view.setBigUint64(4, BigInt(seconds));
	else view.setUint32(4, seconds);
	return new Blob([
		box('ftyp', new Uint8Array(8)),
		box('mdat', new Uint8Array(5000)),
		box('moov', box('udta', new Uint8Array(12)), box('mvhd', header))
	]);
}

// 1904-01-01 to 2026-03-01T10:20:30Z: 44620 days, 10 h 20 min 30 s.
const SECONDS = 44_620 * 86_400 + 10 * 3600 + 20 * 60 + 30;

describe('readRecordedAt', () => {
	it('reads the movie header in both sizes, after the media data', async () => {
		expect(await readRecordedAt(movie(SECONDS), undefined)).toBe('2026-03-01T10:20:30.000Z');
		expect(await readRecordedAt(movie(SECONDS, 1), undefined)).toBe('2026-03-01T10:20:30.000Z');
	});

	it('ignores clocks that were never set', async () => {
		expect(await readRecordedAt(movie(0), undefined)).toBeUndefined();
		expect(await readRecordedAt(movie(24_107 * 86_400), undefined)).toBeUndefined();
		expect(await readRecordedAt(new Blob(['no boxes here at all']), undefined)).toBeUndefined();
	});

	it('prefers a tag with a time of day, and the header over a bare date', async () => {
		const exact = new Date('2025-12-24T18:00:05+01:00');
		expect(await readRecordedAt(movie(SECONDS), exact)).toBe('2025-12-24T17:00:05.000Z');
		expect(await readRecordedAt(movie(SECONDS), new Date('2025-12-24'))).toBe(
			'2026-03-01T10:20:30.000Z'
		);
	});
});

describe('sorting by recording time', () => {
	it('lists files as they were filmed, with undated files last in the order they were added', () => {
		const file = (id: string, recordedAt?: string): MediaMetadata => ({
			id,
			storageType: 'cloud',
			fileName: id,
			fileSize: 1,
			mimeType: 'video/mp4',
			duration: 1,
			width: 1,
			height: 1,
			fps: 30,
			codec: 'avc',
			bitrate: 0,
			tags: ['video'],
			recordedAt
		});
		const media = [
			file('undated-1'),
			file('evening', '2026-03-01T19:00:00.000Z'),
			file('undated-2'),
			file('morning', '2026-03-01T08:00:00+01:00')
		];
		expect(filterAndSortMedia(media, '', 'all', 'recorded').map(({ id }) => id)).toEqual([
			'morning',
			'evening',
			'undated-1',
			'undated-2'
		]);
	});
});
