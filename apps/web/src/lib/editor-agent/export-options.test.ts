import { describe, expect, it } from 'vitest';
import type { PreflightExportResult } from '#lib/video-editor/export/export-plan.ts';
import { agentPreflightRecord } from './export-options';

describe('agentPreflightRecord', () => {
	it('reports kept_pictures_share, splice_refusals, and actionable splice fixes', () => {
		const result: PreflightExportResult = {
			canExport: true,
			pending: false,
			exportPath: 'render',
			predictedRenderPath: 'worker',
			estimatedDurationSeconds: 10,
			checks: [],
			estimatedFileSizeBytes: 8_000_000,
			range: { startFrame: 0, endFrame: 300, frameCount: 300 },
			plan: {
				kind: 'render',
				format: 'mp4',
				parts: [],
				audioPlan: { mode: 'copy', reasons: [] },
				blockers: [
					{
						code: 'overlay',
						itemIds: ['t1'],
						fix: { kind: 'show-on-timeline', itemIds: ['t1'] }
					}
				],
				startFrame: 0,
				endFrame: 300,
				durationSeconds: 10,
				frameRate: 30,
				rotation: 0,
				subtitleMode: 'none',
				reencodedSeconds: 10,
				estimatedBytes: 8_000_000
			},
			splice: {
				totalFrames: 300,
				keptFrames: 0,
				keptShare: 0,
				refusals: [
					{
						code: 'draft-quality',
						itemIds: [],
						fix: { kind: 'use-standard-quality' }
					},
					{
						code: 'source-bitrate',
						itemIds: ['c1'],
						detail: '43 Mbps',
						fix: { kind: 'use-high-quality' }
					}
				]
			}
		};

		const record = agentPreflightRecord(result);
		expect(record.kept_pictures_share).toBe(0);
		expect(record.splice_refusals).toEqual([
			{
				code: 'draft-quality',
				item_ids: [],
				frame: null,
				detail: null,
				fix: { kind: 'use_standard_quality', export_options: { quality: 'standard' } }
			},
			{
				code: 'source-bitrate',
				item_ids: ['c1'],
				frame: null,
				detail: '43 Mbps',
				fix: { kind: 'use_high_quality', export_options: { quality: 'high' } }
			}
		]);
		expect(record.fixes).toContainEqual({
			kind: 'use_standard_quality',
			export_options: { quality: 'standard' }
		});
		expect(record.fixes).toContainEqual({
			kind: 'use_high_quality',
			export_options: { quality: 'high' }
		});
	});

	it('stays short on an edit with hundreds of cuts, and does not offer to move them all', () => {
		const clips = Array.from({ length: 700 }, (_, index) => `clip-${index}`);
		const result: PreflightExportResult = {
			canExport: true,
			pending: false,
			exportPath: 'render',
			predictedRenderPath: 'worker',
			estimatedDurationSeconds: 1400,
			checks: [],
			estimatedFileSizeBytes: 8_000_000,
			range: { startFrame: 0, endFrame: 42_000, frameCount: 42_000 },
			plan: {
				kind: 'render',
				format: 'mp4',
				parts: [],
				audioPlan: {
					mode: 'encode',
					reasons: clips.map((id, index) => ({
						code: 'edited-audio',
						itemIds: [id],
						frame: index * 60
					}))
				},
				blockers: clips.map((id, index) => ({
					code: 'keyframe',
					itemIds: [id],
					frame: index * 60,
					fix: {
						kind: 'snap-cut',
						itemId: id,
						edge: 'start',
						previous: { sourceSeconds: index * 10, deltaFrames: -30, deltaSeconds: -1 }
					}
				})),
				startFrame: 0,
				endFrame: 42_000,
				durationSeconds: 1400,
				frameRate: 30,
				rotation: 0,
				subtitleMode: 'none',
				reencodedSeconds: 1400,
				estimatedBytes: 8_000_000
			},
			splice: {
				totalFrames: 42_000,
				keptFrames: 37_800,
				keptShare: 0.9,
				refusals: [{ code: 'source-h264-profile', itemIds: clips }]
			}
		};

		const record = agentPreflightRecord(result);
		expect(JSON.stringify(record).length).toBeLessThan(3000);
		expect(record.blockers).toMatchObject([
			{ code: 'keyframe', frame: 0, count: 700, item_count: 700 }
		]);
		expect(record.audio_reencoded_because).toMatchObject([{ code: 'edited-audio', count: 700 }]);
		expect(record.fixes).toEqual([]);
		expect(record.reencoded_seconds).toBeCloseTo(140);
	});
});
