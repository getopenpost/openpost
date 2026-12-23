import { describe, expect, it } from 'vitest';
import type { SubComposition, TimelineItem, TimelineTrack } from '../project/types';
import { planMixdown, planNestedMixdown } from './render-plan';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { InstantPlan } from '../export/instant-plan';
import {
	assessExportPreflight,
	type ExportPreflightInput,
	type ExportPreflightSettings
} from './export-preflight';

describe('rendering timeline media', () => {
	function track(
		id: string,
		kind: 'video' | 'audio',
		order: number,
		extra: Partial<TimelineTrack> = {}
	): TimelineTrack {
		return {
			id,
			name: id,
			kind,
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order,
			...extra
		};
	}

	function item(extra: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id: 'item',
			trackId: 'track-video-main',
			from: 0,
			durationInFrames: 100,
			label: '',
			type: 'video',
			...extra
		};
	}

	describe('planMixdown', () => {
		it('applies parent group mute without changing the child track state', () => {
			const group = track('dialogue-group', 'audio', 0, {
				kind: undefined,
				isGroup: true,
				muted: true
			});
			const child = track('dialogue', 'audio', 1, { parentTrackId: group.id });
			const entries = planMixdown(
				[item({ trackId: child.id, type: 'audio', mediaId: 'voice' })],
				[group, child],
				30
			);
			expect(entries).toEqual([]);
			expect(child.muted).toBe(false);
		});

		it('does not double schedule a linked visual and audio wrapper pair', () => {
			const nested: SubComposition = {
				id: 'nested',
				name: 'Nested',
				items: [
					item({
						id: 'leaf',
						type: 'audio',
						trackId: 'nested-audio',
						mediaId: 'voice',
						durationInFrames: 30
					})
				],
				tracks: [track('nested-audio', 'audio', 0)],
				transitions: [],
				fps: 30,
				width: 1920,
				height: 1080,
				durationInFrames: 30
			};
			const wrappers = [
				item({
					id: 'visual-wrapper',
					type: 'composition',
					compositionId: 'nested',
					linkedGroupId: 'pair',
					mediaId: undefined,
					durationInFrames: 30
				}),
				item({
					id: 'audio-wrapper',
					type: 'audio',
					trackId: 'root-audio',
					compositionId: 'nested',
					linkedGroupId: 'pair',
					mediaId: undefined,
					durationInFrames: 30
				})
			];
			const entries = planNestedMixdown(
				wrappers,
				[track('track-video-main', 'video', 0), track('root-audio', 'audio', 1)],
				30,
				[],
				[nested]
			);
			expect(entries.map((entry) => entry.itemId)).toEqual(['audio-wrapper/leaf']);
		});
	});
});

describe('eligibility for export', () => {
	const videoTrack: TimelineTrack = {
		id: 'video-track',
		name: 'Video',
		kind: 'video',
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order: 0
	};

	const video: TimelineItem = {
		id: 'video',
		trackId: videoTrack.id,
		from: 30,
		durationInFrames: 300,
		label: 'Interview',
		type: 'video',
		mediaId: 'media-video'
	};

	const baseSettings: ExportPreflightSettings = {
		format: 'mp4',
		codec: 'avc',
		quality: 'standard',
		width: 1920,
		height: 1080,
		subtitleMode: 'burn'
	};

	function plan(kind: InstantPlan['kind'], patch: Partial<InstantPlan> = {}): InstantPlan {
		return {
			kind,
			format: 'mp4',
			parts: [],
			audioPlan: { mode: kind === 'instant-video' ? 'encode' : 'copy', codec: 'aac', reasons: [] },
			blockers: kind === 'render' ? [{ code: 'keyframe', itemIds: ['video'] }] : [],
			startFrame: 0,
			endFrame: 330,
			durationSeconds: 11,
			frameRate: 30,
			rotation: 0,
			subtitleMode: 'none',
			reencodedSeconds: kind === 'render' ? 11 : 0,
			estimatedBytes: 9_000_000,
			...patch
		};
	}

	const ready = {
		fps: 30,
		items: [video],
		tracks: [videoTrack],
		codecSupported: true,
		audioEncoderSupported: true,
		mediaStatuses: { 'media-video': 'ready' },
		plan: plan('render')
	} satisfies Omit<ExportPreflightInput, 'settings'>;

	describe('assessExportPreflight', () => {
		it('reports a ready worker render with exact range and size estimates', () => {
			const result = assessExportPreflight({ ...ready, settings: baseSettings });

			expect(result.canExport).toBe(true);
			expect(result.exportPath).toBe('render');
			expect(result.predictedRenderPath).toBe('worker');
			expect(result.range).toEqual({
				startFrame: 0,
				endFrame: 330,
				frameCount: 330
			});
			expect(result.estimatedDurationSeconds).toBe(11);
			expect(result.estimatedFileSizeBytes).toBeGreaterThan(11_000_000);
			expect(result.checks.map((check) => check.id)).toEqual([
				'export-range-ready',
				'media-ready',
				'video-codec-supported',
				'worker-render'
			]);
		});

		it('warns when a music bed plays past the last frame of picture', () => {
			const audioTrack: TimelineTrack = { ...videoTrack, id: 'music-track', kind: 'audio' };
			const music: TimelineItem = {
				id: 'music',
				trackId: audioTrack.id,
				from: 0,
				durationInFrames: 1800,
				label: 'Music',
				type: 'audio',
				mediaId: 'media-music'
			};
			const input = {
				...ready,
				items: [video, music],
				tracks: [videoTrack, audioTrack],
				mediaStatuses: { 'media-video': 'ready', 'media-music': 'ready' },
				settings: baseSettings
			} satisfies ExportPreflightInput;
			const tail = assessExportPreflight(input).checks.find(
				(check) => check.id === 'audio-past-picture'
			);
			expect(tail).toMatchObject({ severity: 'warning', pictureEnd: 330, audioEnd: 1800 });
			// Exporting only the picture, or a music bed that ends with it, needs no warning.
			const picture = { ...baseSettings, range: { startFrame: 0, endFrame: 330 } };
			const trimmed = { ...music, durationInFrames: 330 };
			for (const variant of [
				{ ...input, settings: picture },
				{ ...input, items: [video, trimmed] }
			]) {
				expect(assessExportPreflight(variant).checks.map((check) => check.id)).not.toContain(
					'audio-past-picture'
				);
			}
		});

		it('blocks invalid ranges, missing media, and unavailable codecs together', () => {
			const result = assessExportPreflight({
				...ready,
				settings: { ...baseSettings, range: { startFrame: 120, endFrame: 120 } },
				codecSupported: false,
				mediaStatuses: { 'media-video': 'failed' }
			});

			expect(result.canExport).toBe(false);
			expect(result.checks).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ id: 'empty-range', severity: 'error' }),
					expect.objectContaining({
						id: 'missing-media',
						severity: 'error',
						count: 1
					}),
					expect.objectContaining({
						id: 'video-codec-unavailable',
						severity: 'error'
					})
				])
			);
		});

		it('requires audible content for audio export and explains subtitle fallback', () => {
			const audioOnly = assessExportPreflight({
				...ready,
				settings: {
					...baseSettings,
					format: 'wav',
					codec: undefined,
					subtitleMode: 'none'
				},
				items: [{ ...video, type: 'image', mediaId: 'image' }],
				mediaStatuses: { image: 'ready' }
			});
			expect(audioOnly.canExport).toBe(false);
			expect(audioOnly.checks).toContainEqual(
				expect.objectContaining({ id: 'no-audible-content', severity: 'error' })
			);

			const fallback = assessExportPreflight({
				...ready,
				settings: { ...baseSettings, subtitleMode: 'embedded' }
			});
			expect(fallback.canExport).toBe(true);
			expect(fallback.checks).toContainEqual(
				expect.objectContaining({
					id: 'subtitle-burn-fallback',
					severity: 'warning'
				})
			);
		});

		it('waits for the plan and the audio encoder probe before allowing export', () => {
			const result = assessExportPreflight({
				...ready,
				settings: baseSettings,
				plan: undefined,
				audioEncoderSupported: undefined
			});
			expect(result.pending).toBe(true);
			expect(result.canExport).toBe(false);
			expect(result.checks.map((check) => check.id)).toEqual(
				expect.arrayContaining(['instant-checking', 'audio-encoder-checking'])
			);
		});

		it('never offers a format whose audio encoder this browser lacks', () => {
			const mp3 = assessExportPreflight({
				...ready,
				settings: { ...baseSettings, format: 'mp3', codec: undefined },
				audioEncoderSupported: false
			});
			expect(mp3.canExport).toBe(false);
			expect(mp3.checks).toContainEqual({ id: 'audio-encoder-unavailable', severity: 'error' });
		});

		it('announces instant export, skips encoder checks it does not need and lifts the memory limit', () => {
			const instant = assessExportPreflight({
				...ready,
				settings: baseSettings,
				codecSupported: false,
				audioEncoderSupported: false,
				streamingOutputAvailable: true,
				plan: plan('instant', { estimatedBytes: 3 * 1024 ** 3, durationSeconds: 10.5 })
			});
			expect(instant.canExport).toBe(true);
			expect(instant.exportPath).toBe('instant');
			expect(instant.estimatedDurationSeconds).toBe(10.5);
			expect(instant.checks.map((check) => check.id)).toEqual([
				'export-range-ready',
				'media-ready',
				'instant-export'
			]);

			const instantVideo = assessExportPreflight({
				...ready,
				settings: baseSettings,
				codecSupported: false,
				audioEncoderSupported: false,
				plan: plan('instant-video')
			});
			expect(instantVideo.exportPath).toBe('instant-video');
			expect(instantVideo.checks).toContainEqual({
				id: 'audio-encoder-unavailable',
				severity: 'error'
			});
		});

		it('limits the size of a render only when the browser cannot stream it to disk', () => {
			const hour = 60 * 60 * 30;
			const input = {
				...ready,
				settings: { ...baseSettings, range: { startFrame: 0, endFrame: hour } },
				items: [{ ...video, durationInFrames: hour }]
			} satisfies ExportPreflightInput;
			const inMemory = assessExportPreflight(input);
			expect(inMemory.estimatedFileSizeBytes).toBeGreaterThan(2 * 1024 ** 3);
			expect(inMemory.checks).toContainEqual(
				expect.objectContaining({ id: 'output-too-large', severity: 'error' })
			);
			const streamed = assessExportPreflight({ ...input, streamingOutputAvailable: true });
			expect(streamed.estimatedFileSizeBytes).toBe(inMemory.estimatedFileSizeBytes);
			expect(streamed.canExport).toBe(true);
		});

		it('estimates a render at the source bitrate instead of the preset ceiling', () => {
			const source: MediaMetadata = {
				id: 'media-video',
				storageType: 'workspace',
				fileName: 'talk.mp4',
				fileSize: 0,
				mimeType: 'video/mp4',
				duration: 30,
				width: 1920,
				height: 1080,
				fps: 30,
				codec: 'avc',
				bitrate: 6_600_000,
				audioCodec: 'aac',
				tags: []
			};
			const result = assessExportPreflight({ ...ready, settings: baseSettings, media: [source] });
			// 6.6 Mbps minus the audio allowance, plus 192 kb/s of rendered audio, for 11 s.
			const expected = ((6_600_000 - 128_000 + 192_000) * 11) / 8;
			expect(result.estimatedFileSizeBytes).toBeCloseTo(expected, -3);
		});
	});
});
