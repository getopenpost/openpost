import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import {
	planInstantExport,
	planSourceParts,
	type InstantPlanSettings,
	type InstantSourceInfo,
	type InstantVideoStream
} from './instant-plan';

const FPS = 30;

function track(
	id: string,
	kind: 'video' | 'audio',
	order: number,
	patch: Partial<TimelineTrack> = {}
) {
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
		...patch
	} satisfies TimelineTrack;
}

const V1 = track('v1', 'video', 0);
const V2 = track('v2', 'video', 1);
const A1 = track('a1', 'audio', 2);
const A2 = track('a2', 'audio', 3);

function media(id: string, patch: Partial<MediaMetadata> = {}): MediaMetadata {
	return {
		id,
		storageType: 'workspace',
		fileName: `${id}.mp4`,
		fileSize: 1_000_000,
		mimeType: 'video/mp4',
		duration: 20,
		width: 1920,
		height: 1080,
		fps: FPS,
		codec: 'avc',
		bitrate: 6_000_000,
		audioCodec: 'aac',
		hasAudio: true,
		tags: [],
		...patch
	};
}

/** Keyframes every 2 s; B-frames allow clean out-points only every third frame. */
function videoStream(patch: Partial<InstantVideoStream> = {}): InstantVideoStream {
	return {
		trackIndex: 0,
		codec: 'avc',
		codedWidth: 1920,
		codedHeight: 1088,
		rotation: 0,
		fps: FPS,
		colorKey: 'bt709',
		configKey: 'avc1.640028|0164',
		keyframes: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18],
		closedCuts: Array.from({ length: 200 }, (_, index) => (index * 3 + 1) / FPS)
			.concat([2, 4, 6, 8, 10, 12, 14, 16, 18])
			.sort((left, right) => left - right),
		duration: 20,
		...patch
	};
}

function source(mediaId: string, patch: Partial<InstantSourceInfo> = {}): InstantSourceInfo {
	return {
		mediaId,
		duration: 20,
		video: videoStream(),
		audio: {
			trackIndex: 0,
			codec: 'aac',
			sampleRate: 48_000,
			channels: 2,
			configKey: 'mp4a.40.2|1190',
			packetDuration: 1024 / 48_000
		},
		...patch
	};
}

/** A video clip and its linked audio companion, `from` and source start in seconds. */
function clip(
	id: string,
	fromSeconds: number,
	sourceStartSeconds: number,
	durationSeconds: number,
	mediaId = 'm1',
	patch: Partial<TimelineItem> = {}
): TimelineItem[] {
	const base = {
		from: Math.round(fromSeconds * FPS),
		durationInFrames: Math.round(durationSeconds * FPS),
		mediaId,
		sourceStart: Math.round(sourceStartSeconds * FPS),
		sourceEnd: Math.round((sourceStartSeconds + durationSeconds) * FPS),
		sourceFps: FPS,
		linkedGroupId: `${id}-link`
	};
	return [
		{ id, trackId: V1.id, label: id, type: 'video', ...base, ...patch },
		{ id: `${id}-audio`, trackId: A1.id, label: id, type: 'audio', ...base }
	];
}

function project(
	items: TimelineItem[],
	patch: Partial<NonNullable<Project['timeline']>> = {}
): Project {
	return {
		id: 'p',
		name: 'Talk',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 0,
		metadata: { width: 1920, height: 1080, fps: FPS },
		timeline: { tracks: [V1, V2, A1, A2], items, transitions: [], ...patch }
	};
}

function plan(
	items: TimelineItem[],
	settings: Partial<InstantPlanSettings> = {},
	options: {
		media?: MediaMetadata[];
		sources?: InstantSourceInfo[];
		timeline?: Partial<NonNullable<Project['timeline']>>;
		metadata?: Partial<Project['metadata']>;
	} = {}
) {
	const base = project(items, options.timeline);
	base.metadata = { ...base.metadata, ...options.metadata };
	const mediaList = options.media ?? [media('m1'), media('m2')];
	const sources = options.sources ?? [source('m1'), source('m2')];
	return planInstantExport({
		project: base,
		media: mediaList,
		sources: new Map(sources.map((entry) => [entry.mediaId, entry])),
		settings: { format: 'mp4', subtitleMode: 'burn', ...settings }
	});
}

const codes = (result: ReturnType<typeof plan>) => result.blockers.map((blocker) => blocker.code);

describe('instant export plan: layout', () => {
	it('copies three untouched keyframe cuts from one source with their own audio', () => {
		const result = plan([...clip('c1', 0, 0, 4), ...clip('c2', 4, 6, 2), ...clip('c3', 6, 10, 4)]);
		expect(result.kind).toBe('instant');
		expect(result.audioPlan).toEqual({ mode: 'copy', codec: 'aac', reasons: [] });
		expect(
			result.parts.map(({ sourceStart, sourceEnd, outputStart }) => [
				sourceStart,
				sourceEnd,
				outputStart
			])
		).toEqual([
			[0, 4, 0],
			[6, 8, 4],
			[10, 14, 6]
		]);
		expect(result.reencodedSeconds).toBe(0);
		expect(result.durationSeconds).toBeCloseTo(10);
		expect(result.estimatedBytes).toBe(Math.ceil((6_000_000 * 10) / 8));
	});

	it('merges a razor split that continues the same source into one packet range', () => {
		const result = plan([...clip('c1', 0, 2, 1.1), ...clip('c2', 1.1, 3.1, 2.9)]);
		expect(result.kind).toBe('instant');
		expect(result.parts).toHaveLength(1);
		expect(result.parts[0]).toMatchObject({ itemIds: ['c1', 'c2'], sourceStart: 2, sourceEnd: 6 });
	});

	it('names a gap and offers to close it', () => {
		const result = plan([...clip('c1', 0, 0, 2), ...clip('c2', 3, 4, 2)]);
		expect(result.kind).toBe('render');
		expect(result.blockers).toContainEqual({
			code: 'gap',
			itemIds: [],
			frame: 60,
			fix: { kind: 'close-gap', frame: 60, durationInFrames: 30 }
		});
	});

	it('blocks overlays, a second video track and sequence grades on hidden tracks by item', () => {
		const text: TimelineItem = {
			id: 'title',
			trackId: V2.id,
			from: 30,
			durationInFrames: 30,
			label: 'Title',
			type: 'text'
		};
		const grade: TimelineItem = {
			id: 'grade',
			trackId: 'hidden',
			from: 0,
			durationInFrames: 60,
			label: 'Grade',
			type: 'adjustment',
			sequenceColorGrade: true
		};
		const result = plan([...clip('c1', 0, 0, 4), text, grade]);
		expect(result.blockers.filter((blocker) => blocker.code === 'overlay')).toEqual([
			expect.objectContaining({ itemIds: ['title'], frame: 30 }),
			expect.objectContaining({ itemIds: ['grade'] })
		]);
		const second = plan([...clip('c1', 0, 0, 4), { ...clip('pip', 1, 0, 1)[0]!, trackId: V2.id }]);
		expect(codes(second)).toContain('multiple-tracks');
	});

	it('skips disabled items so a disabled overlay does not block and a disabled clip leaves a gap', () => {
		const text: TimelineItem = {
			id: 'title',
			trackId: V2.id,
			from: 0,
			durationInFrames: 30,
			label: 'Title',
			type: 'text',
			disabled: true
		};
		expect(plan([...clip('c1', 0, 0, 4), text]).kind).toBe('instant');
		const [middle, middleAudio] = clip('c2', 2, 2, 2);
		const result = plan([
			...clip('c1', 0, 0, 2),
			{ ...middle!, disabled: true },
			{ ...middleAudio!, disabled: true },
			...clip('c3', 4, 4, 2)
		]);
		expect(codes(result)).toEqual(['gap']);
	});

	it('blocks edited clips and transitions with the clip id', () => {
		// SAFETY: each patch is a partial clip; effects only need the fields the planner reads.
		const edited = [
			{ demo: { role: 'screen', framing: 'follow-focus' } },
			{
				demo: {
					role: 'screen',
					focus: [
						{ id: 'one', start: 0, end: 2, target: { x: 0, y: 0 }, zoom: 2, motion: 'smooth' }
					]
				}
			},
			{ demo: { role: 'screen', cursor: { mode: 'pointer' } } },
			{ clipShadow: { color: '#000000', blur: 10, offsetX: 0, offsetY: 3 } },
			{ speed: 2 },
			{ crop: { top: 0.1 } },
			{ effects: [{ id: 'e', type: 'brightness', enabled: true }] },
			{ fadeIn: 0.5 },
			{ transform: { x: 40 } },
			{ isReversed: true }
		] as Partial<TimelineItem>[];
		for (const patch of edited) {
			const result = plan(clip('c1', 0, 0, 4, 'm1', patch));
			expect(result.blockers[0], JSON.stringify(patch)).toMatchObject({
				code: 'edited-video',
				itemIds: ['c1']
			});
		}
		const result = plan(
			[...clip('c1', 0, 0, 2), ...clip('c2', 2, 4, 2)],
			{},
			{
				timeline: {
					transitions: [
						{ id: 't', type: 'crossfade', durationInFrames: 10, fromItemId: 'c1', toItemId: 'c2' }
					]
				}
			}
		);
		expect(codes(result)).toEqual(['transition', 'transition']);
	});

	it('plans an In/Out range by clipping clips to it', () => {
		const result = plan(clip('c1', 0, 0, 10), { range: { startFrame: 60, endFrame: 4 * 30 + 1 } });
		expect(result.kind).toBe('instant');
		expect(result.parts[0]).toMatchObject({ sourceStart: 2, outputStart: 0 });
		expect(result.parts[0]!.sourceEnd).toBeCloseTo(121 / FPS);
	});

	it('reports missing media and unread sources instead of guessing', () => {
		expect(codes(plan(clip('c1', 0, 0, 2, 'gone')))).toContain('missing-media');
		expect(codes(plan(clip('c1', 0, 0, 2), {}, { sources: [] }))).toContain('source-unread');
		expect(codes(plan([], {}))).toEqual(['empty-range']);
		expect(codes(plan(clip('c1', 0, 0, 2), { format: 'png-sequence' }))).toEqual(['format']);
	});
});

describe('instant export plan: output and sources', () => {
	it('names output gates with one-click fixes', () => {
		expect(plan(clip('c1', 0, 0, 2), { width: 1280, height: 720 }).blockers).toEqual([
			{
				code: 'output-size',
				itemIds: [],
				fix: { kind: 'use-source-size', width: 1920, height: 1080 }
			}
		]);
		expect(
			plan(clip('c1', 0, 0, 2), {}, { metadata: { width: 1080, height: 1920 } }).blockers[0]
		).toMatchObject({
			code: 'canvas-size',
			fix: { kind: 'set-canvas-size', width: 1920, height: 1080 }
		});
		expect(plan(clip('c1', 0, 0, 2), { codec: 'hevc' }).blockers).toEqual([
			{ code: 'video-codec', itemIds: [], fix: { kind: 'use-source-codec', codec: 'avc' } }
		]);
		expect(plan(clip('c1', 0, 0, 2), { format: 'webm' }).blockers).toContainEqual({
			code: 'container',
			itemIds: [],
			fix: { kind: 'use-container', format: 'mp4' }
		});
		expect(codes(plan(clip('c1', 0, 0, 2), {}, { metadata: { fps: 25 } }))).toContain('frame-rate');
	});

	it('joins sources only when codec, size, rate, rotation, color and decoder config match', () => {
		const items = [...clip('c1', 0, 0, 2), ...clip('c2', 2, 2, 2, 'm2')];
		expect(plan(items).kind).toBe('instant');
		const cases: Array<[Partial<InstantVideoStream>, string]> = [
			[{ codec: 'hevc' }, 'codec'],
			[{ codedWidth: 1280 }, 'size'],
			[{ fps: 25 }, 'frame-rate'],
			[{ rotation: 90 }, 'rotation'],
			[{ colorKey: 'bt2020' }, 'color'],
			[{ configKey: 'avc1.64001f|0164' }, 'decoder-config']
		];
		for (const [patch, detail] of cases) {
			const result = plan(
				items,
				{},
				{
					sources: [source('m1'), source('m2', { video: videoStream(patch) })]
				}
			);
			expect(result.blockers).toContainEqual(
				expect.objectContaining({ code: 'source-mismatch', itemIds: ['c2'], detail })
			);
		}
	});
});

describe('instant export plan: cut points', () => {
	it('blocks a start between keyframes with snaps to either neighbour', () => {
		const result = plan(clip('c1', 0, 3, 3));
		expect(result.blockers).toEqual([
			{
				code: 'keyframe',
				itemIds: ['c1'],
				frame: 0,
				fix: {
					kind: 'snap-cut',
					itemId: 'c1',
					edge: 'start',
					previous: { sourceSeconds: 2, deltaSeconds: -1, deltaFrames: -30 },
					next: { sourceSeconds: 4, deltaSeconds: 1, deltaFrames: 30 }
				}
			}
		]);
	});

	it('never snaps a jump cut back into the source it removed', () => {
		// Source 2–5 s was removed (a transcript edit): the keyframe at 4 s lies inside it.
		const result = plan([...clip('c1', 0, 0, 2), ...clip('c2', 2, 5, 3)]);
		expect(result.blockers).toEqual([
			{
				code: 'keyframe',
				itemIds: ['c2'],
				frame: 60,
				fix: {
					kind: 'snap-cut',
					itemId: 'c2',
					edge: 'start',
					previous: undefined,
					next: { sourceSeconds: 6, deltaSeconds: 1, deltaFrames: 30 }
				}
			}
		]);
		// When the only inward keyframe is past the clip, no snap is offered at all.
		const short = plan([...clip('c1', 0, 0, 2), ...clip('c2', 2, 5, 0.5)]);
		expect(short.blockers[0]).toMatchObject({
			code: 'keyframe',
			fix: { previous: undefined, next: undefined }
		});
	});

	it('copies from the previous keyframe with fast cuts and reports the added lead-in', () => {
		const result = plan([...clip('c1', 0, 3, 3), ...clip('c2', 3, 10, 2)], { cuts: 'fast' });
		expect(result.kind).toBe('instant');
		expect(result.parts[0]).toMatchObject({ sourceStart: 2, leadIn: 1, outputStart: 0 });
		expect(result.parts[1]).toMatchObject({ sourceStart: 10, outputStart: 4 });
		expect(result.durationSeconds).toBeCloseTo(6);
	});

	it('requires out-points on a decode-order cut in B-frame sources', () => {
		// 2 s + 2 frames splits a reordered group: 2 s + 1 frame is the nearest earlier cut.
		const result = plan(clip('c1', 0, 0, 2 + 2 / FPS));
		expect(result.blockers[0]).toMatchObject({
			code: 'out-point',
			itemIds: ['c1'],
			fix: {
				edge: 'end',
				previous: { deltaFrames: -1 },
				next: { deltaFrames: 2 }
			}
		});
		const fast = plan(clip('c1', 0, 0, 2 + 2 / FPS), { cuts: 'fast' });
		expect(fast.kind).toBe('instant');
		expect(fast.parts[0]!.sourceEnd).toBeCloseTo(2 + 4 / FPS);
		expect(fast.parts[0]!.leadOut).toBeCloseTo(2 / FPS);
	});

	it('accepts any out-point when frames are stored in presentation order', () => {
		const result = plan(
			clip('c1', 0, 0, 2 + 2 / FPS),
			{},
			{
				sources: [source('m1', { video: videoStream({ closedCuts: null }) })]
			}
		);
		expect(result.kind).toBe('instant');
	});

	it('treats an unknown keyframe map as a keyframe blocker after the first frame', () => {
		const result = plan(
			clip('c1', 0, 0.5, 1),
			{},
			{
				sources: [source('m1', { video: videoStream({ keyframes: [], closedCuts: null }) })]
			}
		);
		expect(codes(result)).toEqual(['keyframe']);
	});
});

describe('instant export plan: audio', () => {
	function music(): TimelineItem {
		return {
			id: 'music',
			trackId: A2.id,
			from: 0,
			durationInFrames: 120,
			label: 'Bed',
			type: 'audio',
			mediaId: 'song'
		};
	}

	it('keeps video copied and encodes only the mix when a music bed plays', () => {
		const result = plan(
			[...clip('c1', 0, 0, 4), music()],
			{},
			{
				media: [
					media('m1'),
					media('song', { mimeType: 'audio/mpeg', codec: '', width: 0, height: 0 })
				]
			}
		);
		expect(result.kind).toBe('instant-video');
		expect(result.blockers).toEqual([]);
		expect(result.audioPlan).toEqual({
			mode: 'encode',
			codec: 'aac',
			reasons: [{ code: 'other-audio', itemIds: ['music'], frame: 0 }]
		});
		expect(result.reencodedSeconds).toBe(0);
		const webm = plan(
			[...clip('c1', 0, 0, 4, 'v'), music()],
			{ format: 'webm' },
			{
				media: [media('v', { codec: 'vp9' }), media('song')],
				sources: [source('v', { video: videoStream({ codec: 'vp9', closedCuts: null }) })]
			}
		);
		expect(webm.audioPlan.codec).toBe('opus');
	});

	it('encodes audio for edited, muted, master-bus and mismatched audio but never blocks video', () => {
		const volume = clip('c1', 0, 0, 2);
		volume[1] = { ...volume[1]!, volume: 0.5 };
		expect(plan(volume).audioPlan.reasons[0]).toMatchObject({
			code: 'edited-audio',
			itemIds: ['c1-audio']
		});

		const muted = [...clip('c1', 0, 0, 2), ...clip('c2', 2, 2, 2)];
		muted[3] = { ...muted[3]!, volume: 0 };
		expect(plan(muted).audioPlan.reasons[0]).toMatchObject({ code: 'muted-clip' });

		expect(
			plan(clip('c1', 0, 0, 2), {}, { timeline: { masterVolumeDb: -3 } }).audioPlan.reasons
		).toEqual([{ code: 'master-audio', itemIds: [] }]);

		const joined = plan(
			[...clip('c1', 0, 0, 2), ...clip('c2', 2, 2, 2, 'm2')],
			{},
			{
				sources: [
					source('m1'),
					{ ...source('m2'), audio: { ...source('m2').audio!, sampleRate: 44_100 } }
				]
			}
		);
		expect(joined.kind).toBe('instant-video');
		expect(joined.audioPlan.reasons).toEqual([{ code: 'audio-mismatch', itemIds: ['c2'] }]);
	});

	it('writes no audio track when every clip is silent', () => {
		const result = plan(
			clip('c1', 0, 0, 2),
			{},
			{
				timeline: { tracks: [V1, V2, { ...A1, muted: true }, A2] }
			}
		);
		expect(result.kind).toBe('instant');
		expect(result.audioPlan.mode).toBe('none');
	});

	it('treats aligned unlinked audio as the clip audio, but not a doubled copy', () => {
		const [video, audio] = clip('c1', 0, 0, 2);
		const unlinked = [
			{ ...video!, linkedGroupId: undefined, audioDetached: true },
			{ ...audio!, linkedGroupId: undefined }
		];
		expect(plan(unlinked).audioPlan.mode).toBe('copy');
		const doubled = [
			{ ...video!, linkedGroupId: undefined },
			{ ...audio!, linkedGroupId: undefined }
		];
		expect(plan(doubled).audioPlan.reasons[0]).toMatchObject({ code: 'other-audio' });
	});

	it('never lets fast cuts desynchronise an encoded mix', () => {
		const result = plan(
			[...clip('c1', 0, 3, 3), { ...music(), durationInFrames: 90 }],
			{ cuts: 'fast' },
			{
				media: [media('m1'), media('song')]
			}
		);
		expect(codes(result)).toEqual(['keyframe']);
	});
});

describe('instant export plan: captions and audio-only', () => {
	const captions: TimelineItem = {
		id: 'subs',
		trackId: V2.id,
		from: 0,
		durationInFrames: 60,
		label: 'Captions',
		type: 'subtitle',
		cues: []
	};

	it('copies with sidecar or embedded captions and blocks burned ones', () => {
		expect(plan([...clip('c1', 0, 0, 2), captions], { subtitleMode: 'sidecar' })).toMatchObject({
			kind: 'instant',
			subtitleMode: 'sidecar'
		});
		expect(plan([...clip('c1', 0, 0, 2), captions]).blockers).toEqual([
			{ code: 'captions-burn', itemIds: ['subs'], frame: 0, fix: { kind: 'use-sidecar-captions' } }
		]);
		expect(codes(plan([...clip('c1', 0, 0, 2), captions], { subtitleMode: 'embedded' }))).toEqual([
			'captions-embed'
		]);
		const webm = plan(
			[...clip('c1', 0, 0, 2, 'v'), captions],
			{ format: 'webm', subtitleMode: 'embedded' },
			{
				media: [media('v', { codec: 'vp9', audioCodec: 'opus' })],
				sources: [
					source('v', {
						video: videoStream({ codec: 'vp9', closedCuts: null }),
						audio: { ...source('v').audio!, codec: 'opus' }
					})
				]
			}
		);
		expect(webm).toMatchObject({ kind: 'instant', subtitleMode: 'embedded' });
	});

	it('copies an untouched audio lane when the output codec matches the source', () => {
		const items = [...clip('c1', 0, 0, 2), ...clip('c2', 2, 5, 2)];
		const result = plan(items, { format: 'aac' });
		expect(result.kind).toBe('instant');
		expect(result.parts.map((part) => part.itemIds)).toEqual([['c1-audio'], ['c2-audio']]);
		expect(codes(plan(items, { format: 'wav' }))).toEqual(['audio-codec']);
		expect(
			codes(plan([...clip('c1', 0, 0, 2), ...clip('c2', 3, 5, 2)], { format: 'aac' }))
		).toEqual(['gap']);
	});
});

describe('planSourceParts', () => {
	it('checks Quick Cut ranges without a timeline, with per-range cut modes', () => {
		const sources = new Map([['m1', source('m1')]]);
		const result = planSourceParts(
			[
				{ itemIds: ['s1'], mediaId: 'm1', sourceStart: 0, sourceEnd: 2 },
				{ itemIds: ['s2'], mediaId: 'm1', sourceStart: 4.5, sourceEnd: 6, cuts: 'fast' },
				{ itemIds: ['s3'], mediaId: 'm1', sourceStart: 9, sourceEnd: 10 }
			],
			sources,
			{ format: 'mp4', fps: FPS, video: true, audio: 'copy' }
		);
		expect(result.blockers.map((blocker) => [blocker.code, blocker.itemIds])).toEqual([
			['keyframe', ['s3']]
		]);
		expect(result.parts[1]).toMatchObject({ sourceStart: 4, leadIn: 0.5, outputStart: 2 });
		expect(result.hasAudio).toBe(true);
	});
});
