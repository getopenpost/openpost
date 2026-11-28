import { describe, expect, it } from 'vitest';
import { CutListError, chaptersFromMarkers, formatCutList, parseCutList } from './cut-list';

describe('parseCutList', () => {
	it('reads CSV seconds and timecodes with an optional header and names', () => {
		expect(parseCutList('3,8\n12.5,17,Second take\n', 'csv-seconds', 60)).toEqual([
			{ start: 3, end: 8, name: undefined },
			{ start: 12.5, end: 17, name: 'Second take' }
		]);
		expect(
			parseCutList(
				'Start,End,Name\r\n00:00:22.300,00:00:28.000,"Intro, again"\r\n',
				'csv-timecode',
				60
			)
		).toEqual([{ start: 22.3, end: 28, name: 'Intro, again' }]);
	});

	it('runs a missing end to the next start, then to the end of the source', () => {
		expect(parseCutList('0:05 Hook\n1:10 Demo', 'chapters', 90)).toEqual([
			{ start: 5, end: 70, name: 'Hook' },
			{ start: 70, end: 90, name: 'Demo' }
		]);
	});

	it('reads SRT cues as ranges', () => {
		const srt =
			'1\n00:00:01,000 --> 00:00:02,500\nHello\nthere\n\n2\n00:00:04,000 --> 00:00:05,000\nBye\n';
		expect(parseCutList(srt, 'srt', 10)).toEqual([
			{ start: 1, end: 2.5, name: 'Hello there' },
			{ start: 4, end: 5, name: 'Bye' }
		]);
	});

	it('names the row that cannot be used', () => {
		expect(() => parseCutList('1,2\nx,4', 'csv-seconds', 10)).toThrow(
			expect.objectContaining({ code: 'invalid-row', row: 2 })
		);
		expect(() => parseCutList('1,20', 'csv-seconds', 10)).toThrow(
			expect.objectContaining({ code: 'outside', row: 1 })
		);
		expect(() => parseCutList('', 'srt', 10)).toThrow(CutListError);
	});
});

describe('formatCutList', () => {
	it('writes every format so it reads back', () => {
		const ranges = [
			{ start: 3, end: 8.25, name: 'First' },
			{ start: 12.5, end: 17 }
		];
		for (const format of ['csv-seconds', 'csv-timecode', 'tsv-timecode', 'srt'] as const) {
			expect(parseCutList(formatCutList(ranges, format), format, 60)).toEqual([
				{ start: 3, end: 8.25, name: 'First' },
				{ start: 12.5, end: 17, name: format === 'srt' ? 'Clip 2' : undefined }
			]);
		}
		expect(formatCutList(ranges, 'chapters')).toBe('00:03 First\n00:12 Clip 2');
	});
});

describe('chaptersFromMarkers', () => {
	it('keeps the chapter in progress at the start of the range', () => {
		const markers = [
			{ id: '1', frame: 0, label: 'Intro', color: '#fff' },
			{ id: '2', frame: 300, label: 'Demo', color: '#fff' }
		];
		expect(chaptersFromMarkers(markers, 30, { startFrame: 150, endFrame: 900 })).toBe(
			'00:00 Intro\n00:05 Demo'
		);
	});
});
