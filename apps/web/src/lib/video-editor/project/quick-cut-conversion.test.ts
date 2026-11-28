import { describe, expect, it } from 'vitest';
import {
	convertedProjectId,
	parseQuickCutDocument,
	quickCutClips,
	quickCutSeed
} from './quick-cut-conversion';

function document(overrides: { removeMarkedRanges?: boolean } = {}) {
	return parseQuickCutDocument({
		version: 1,
		id: 'qc-1',
		name: 'Interview',
		cutMode: 'nearestKeyframe',
		merge: true,
		createdAt: 1,
		updatedAt: 2,
		sources: [
			{
				id: 'a',
				name: 'a.mp4',
				size: 10,
				mimeType: 'video/mp4',
				duration: 30,
				selectedVideoTrackIndex: 0,
				selectedAudioTrackIndices: [1]
			},
			{ id: 'b', name: 'b.mp4', size: 20, mimeType: 'video/mp4', duration: 20 }
		],
		segments: [
			{ id: '1', sourceId: 'a', start: 2, end: 8, name: 'Hook' },
			{ id: '2', sourceId: 'a', start: 12, end: 15, enabled: false },
			{ id: '3', sourceId: 'b', start: 0, end: 5 }
		],
		markers: [{ id: 'm', sourceId: 'a', time: 4, name: 'Point' }],
		...overrides
	});
}

describe('quickCutClips', () => {
	it('keeps segment order, disables disabled segments and carries the stream choice', () => {
		expect(quickCutClips(document())).toEqual([
			{ sourceId: 'a', start: 2, end: 8, name: 'Hook', audioStreamIndex: 1, videoStreamIndex: 0 },
			{
				sourceId: 'a',
				start: 12,
				end: 15,
				name: undefined,
				disabled: true,
				audioStreamIndex: 1,
				videoStreamIndex: 0
			},
			{ sourceId: 'b', start: 0, end: 5, name: undefined, disabled: undefined }
		]);
	});

	it('keeps what lies outside the marked ranges when the project removed them', () => {
		const clips = quickCutClips(document({ removeMarkedRanges: true }));
		expect(clips.map(({ sourceId, start, end }) => [sourceId, start, end])).toEqual([
			['a', 0, 2],
			['a', 8, 30],
			['b', 5, 20]
		]);
	});
});

describe('quickCutSeed', () => {
	it('groups consecutive clips of one file and maps markers into them', () => {
		const files = new Map([
			['a', new File(['a'], 'a.mp4')],
			['b', new File(['b'], 'b.mp4')]
		]);
		const seed = quickCutSeed(document(), files);
		expect(seed.sourceIds).toEqual(['a', 'b']);
		expect(seed.sources.map((source) => source.ranges?.length)).toEqual([2, 1]);
		expect(seed.markers).toEqual([{ sourceIndex: 0, seconds: 4, label: 'Point' }]);
		expect(seed.snapCutsToKeyframes).toBe(true);
		expect(seed.id).toBe(convertedProjectId('qc-1'));
	});

	it('leaves out clips whose file is missing', () => {
		const seed = quickCutSeed(document(), new Map([['b', new File(['b'], 'b.mp4')]]));
		expect(seed.sourceIds).toEqual(['b']);
		expect(seed.markers).toEqual([]);
	});
});

describe('convertedProjectId', () => {
	it('is a stable UUID per Quick Cut project', () => {
		expect(convertedProjectId('qc-1')).toBe(convertedProjectId('qc-1'));
		expect(convertedProjectId('qc-1')).not.toBe(convertedProjectId('qc-2'));
		expect(convertedProjectId('qc-1')).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
		);
	});
});
