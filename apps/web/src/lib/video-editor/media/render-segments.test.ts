import { describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { ExportPiece, SpliceGroup } from '../export/splice-plan';
import type { Project, TimelineItem, TimelineTrack, TimelineTransition } from '../project/types';
import { frameToSourceSeconds } from './render-plan';
import {
	encodeSegmentsInWorkers,
	KEY_FRAME_SECONDS,
	planVideoSegments,
	segmentWorkerCount,
	segmentWorkerLimits,
	type EncodedVideoSegment,
	type OpenSegmentWorker,
	type SegmentWorkerEvent,
	type VideoSegment,
	type VideoSegmentJob
} from './render-segments';
import {
	WARM_UP_FRAMES,
	WARM_UP_FRAMES_AFTER_COPY,
	WARM_UP_FRAMES_AFTER_CUT
} from './segment-plan';
import { coalesceHardwareSegments } from './hardware-segment-plan';
import { emptySegmentTimingStats } from './export-timing-report';

class FakeWorker {
	asked: VideoSegment[] = [];
	terminated = false;
	constructor(readonly emit: (event: SegmentWorkerEvent) => void) {}
	encode(segment: VideoSegment): void {
		this.asked.push(segment);
	}
	terminate(): void {
		this.terminated = true;
	}
	finish(codec = 'avc1', packetBytes = 0): void {
		const { index } = this.asked.at(-1)!;
		this.emit({
			type: 'segment-encoded',
			segment: encoded(index, codec, packetBytes)
		});
	}
}

function encoded(index: number, codec = 'avc1', packetBytes = 0): EncodedVideoSegment {
	return {
		index,
		encodedFrames: 0,
		decoderConfig: { codec },
		packets:
			packetBytes > 0
				? [
						{
							data: new Uint8Array(packetBytes),
							type: 'key',
							timestamp: index,
							duration: 1
						}
					]
				: []
	};
}

function makeTrack(id: string, order: number, visible = true): TimelineTrack {
	return {
		id,
		name: id,
		kind: 'video',
		order,
		height: 80,
		visible,
		locked: false,
		muted: false,
		solo: false
	};
}

function makeMedia(
	id: string,
	{
		width = 1920,
		height = 1080,
		fps = 30,
		duration = 120,
		keyframeTimestamps,
		gopInterval
	}: {
		width?: number;
		height?: number;
		fps?: number;
		duration?: number;
		keyframeTimestamps?: number[];
		gopInterval?: number;
	} = {}
): MediaMetadata {
	return {
		id,
		storageType: 'cloud',
		fileName: `${id}.mp4`,
		fileSize: 1_000_000,
		mimeType: 'video/mp4',
		duration,
		width,
		height,
		fps,
		bitrate: 10_000_000,
		codec: 'avc',
		keyframeTimestamps,
		gopInterval,
		tags: ['video']
	};
}

function makeProject({
	fps = 30,
	width = 1920,
	height = 1080,
	duration = 40,
	tracks = [makeTrack('v0', 0)],
	items = [],
	transitions = []
}: {
	fps?: number;
	width?: number;
	height?: number;
	duration?: number;
	tracks?: TimelineTrack[];
	items?: TimelineItem[];
	transitions?: TimelineTransition[];
}): Project {
	return {
		id: 'p',
		name: 'Project',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration,
		metadata: { width, height, fps },
		timeline: { tracks, items, transitions }
	};
}

function makeVideoItem(
	id: string,
	{
		trackId = 'v0',
		mediaId = 'm0',
		from,
		durationInFrames,
		sourceStart = 0,
		sourceFps = 30,
		sourceWidth = 1920,
		sourceHeight = 1080,
		speed,
		isReversed
	}: {
		trackId?: string;
		mediaId?: string;
		from: number;
		durationInFrames: number;
		sourceStart?: number;
		sourceFps?: number;
		sourceWidth?: number;
		sourceHeight?: number;
		speed?: number;
		isReversed?: boolean;
	}
): TimelineItem {
	return {
		id,
		type: 'video',
		trackId,
		mediaId,
		from,
		durationInFrames,
		label: id,
		sourceStart,
		sourceFps,
		sourceWidth,
		sourceHeight,
		speed,
		isReversed
	};
}

function start(
	seconds: number,
	workerCount: number,
	{
		signal,
		pieces,
		encoding = workerCount
	}: { signal?: AbortSignal; pieces?: ExportPiece[]; encoding?: number } = {}
) {
	const project: Project = {
		id: 'p',
		name: 'Project',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: seconds,
		metadata: { width: 64, height: 64, fps: 30 }
	};
	const workers: FakeWorker[] = [];
	const openWorker: OpenSegmentWorker = (_job, emit) => {
		const worker = new FakeWorker(emit);
		workers.push(worker);
		return worker;
	};
	const onProgress = vi.fn<(frames: number) => void>();
	const job: VideoSegmentJob = {
		project,
		settings: {
			format: 'mp4',
			codec: 'avc',
			bitrate: 1,
			width: 64,
			height: 64,
			startFrame: 0,
			burnSubtitles: false
		},
		totalFrames: seconds * 30,
		pieces,
		signal,
		onProgress
	};
	const written: number[] = [];
	const done = (async () => {
		for await (const segment of encodeSegmentsInWorkers(
			job,
			{ total: workerCount, encoding },
			openWorker
		))
			written.push(segment.index);
	})();
	// Failures are asserted later in each test; this keeps an early one from being unhandled.
	done.catch(() => undefined);
	return { workers, written, done, onProgress };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Deterministic Mulberry32 PRNG for reproducible random timeline coverage tests. */
function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe('video segments', () => {
	it.each([
		{ frames: 450, fps: 30, workers: 4 },
		{ frames: 36_000, fps: 30, workers: 4 },
		{ frames: 1799, fps: 30_000 / 1001, workers: 3 },
		{ frames: 7, fps: 25, workers: 4 }
	])('covers $frames frames once and cuts only on key frames', ({ frames, fps, workers }) => {
		const segments = planVideoSegments([{ firstFrame: 0, frameCount: frames }], fps, workers);
		let next = 0;
		for (const segment of segments) {
			expect(segment.firstFrame).toBe(next);
			// The first frame at or after an even second is where a single encoder puts a key frame.
			const seconds = segment.firstFrame / fps;
			expect(seconds % 2).toBeLessThan(1 / fps);
			next += segment.frameCount;
		}
		expect(next).toBe(frames);
	});

	it('gives every worker part of a short video', () => {
		expect(planVideoSegments([{ firstFrame: 0, frameCount: 15 * 30 }], 30, 4)).toHaveLength(4);
	});

	it('scales encoded and splice segment sizes by frame count at 60 fps and keeps the clips of a short reel whole', () => {
		const fps = 60;
		const kfs = Array.from({ length: 40 }, (_, i) => i);
		const media = [makeMedia('m60', { fps, keyframeTimestamps: kfs })];
		// Two 7-second encoded clips + two 7-second copied clips at 60 fps (420 frames each).
		const items = [0, 1, 2, 3].map((i) =>
			makeVideoItem(`c${i}`, {
				mediaId: 'm60',
				from: i * 420,
				durationInFrames: 420,
				sourceStart: i * 500,
				sourceFps: fps
			})
		);
		const project = makeProject({ fps, duration: 28, items });
		const groups = Array.from({ length: 7 }, (_, g) => ({
			start: g,
			advances: Array<boolean>(60).fill(true)
		}));
		const pieces: ExportPiece[] = [
			{
				firstFrame: 0,
				frameCount: 420,
				splice: { itemId: 'c0', mediaId: 'm60', input: 1, groups }
			},
			{ firstFrame: 420, frameCount: 420 },
			{
				firstFrame: 840,
				frameCount: 420,
				splice: { itemId: 'c2', mediaId: 'm60', input: 1, groups }
			},
			{ firstFrame: 1260, frameCount: 420 }
		];
		const segments = planVideoSegments(pieces, fps, 8, {
			project,
			media,
			startFrame: 0,
			bitrate: 14_000_000
		});
		const spliceSegs = segments.filter((s) => s.splice);
		const encodeSegs = segments.filter((s) => !s.splice);
		expect(spliceSegs.length).toBeGreaterThanOrEqual(6);
		expect(Math.max(...spliceSegs.map((s) => s.frameCount))).toBeLessThanOrEqual(120);
		expect(encodeSegs.length).toBeGreaterThanOrEqual(6);

		// Three 4 s clips: smaller pieces would decode more of the recording and finish later.
		const reelKfs = Array.from({ length: 40 }, (_, i) => i);
		const reelMedia = [
			makeMedia('p4k', {
				width: 3840,
				height: 2160,
				fps: 30,
				keyframeTimestamps: reelKfs
			})
		];
		const reelItems = [0, 1, 2].map((i) =>
			makeVideoItem(`r${i}`, {
				mediaId: 'p4k',
				from: i * 120,
				durationInFrames: 120,
				sourceStart: i * 300,
				sourceFps: 30,
				sourceWidth: 3840,
				sourceHeight: 2160
			})
		);
		const reelProject = makeProject({
			fps: 30,
			duration: 12,
			items: reelItems
		});
		const reelSegs = planVideoSegments([{ firstFrame: 0, frameCount: 360 }], 30, 6, {
			project: reelProject,
			media: reelMedia,
			startFrame: 0,
			bitrate: 12_000_000
		});
		expect(reelSegs.map((s) => s.frameCount)).toEqual([120, 120, 120]);
	});

	it('scales worker counts across core counts, encoder type, memory tiers, and 4K', () => {
		// Software 1080p across 4, 8, 12, 16, 24, 32 threads on 8 GB / unknown memory.
		expect(segmentWorkerCount(4, 8)).toBe(2);
		expect(segmentWorkerCount(8, 8)).toBe(4);
		expect(segmentWorkerCount(12, 8)).toBe(6);
		expect(segmentWorkerCount(16, 8)).toBe(8);
		expect(segmentWorkerCount(24, 8)).toBe(10);
		expect(segmentWorkerCount(32, undefined)).toBe(10);

		// Low memory bounds workers regardless of core count.
		expect(segmentWorkerCount(16, 4)).toBe(2);
		expect(segmentWorkerCount(16, 2)).toBe(1);

		// Hardware encoders cap concurrent sessions even on many-core CPUs.
		expect(segmentWorkerCount(4, 8, { hardware: true })).toBe(2);
		expect(segmentWorkerCount(8, 8, { hardware: true })).toBe(4);
		expect(segmentWorkerCount(16, 8, { hardware: true })).toBe(4);
		expect(segmentWorkerCount(32, 16, { hardware: true })).toBe(4);

		// 4K output (~1.4 GB per worker) stays bounded by RAM on 4/8/16 GB machines.
		const uhd = { width: 3840, height: 2160 };
		expect(segmentWorkerCount(16, 4, uhd)).toBe(1);
		expect(segmentWorkerCount(16, 8, uhd)).toBe(2);
		expect(segmentWorkerCount(16, 16, uhd)).toBe(4);
		expect(segmentWorkerCount(16, 8, { ...uhd, hardware: true })).toBe(2);

		// 4K recordings hold bounded decoded pictures too, whatever size comes out.
		const sourcePixels = 3840 * 2160;
		expect(segmentWorkerCount(16, 8, { sourcePixels })).toBe(4);
		expect(segmentWorkerCount(16, 32, { sourcePixels })).toBe(8);
		expect(segmentWorkerCount(16, 8, { ...uhd, sourcePixels })).toBe(1);
		expect(segmentWorkerCount(16, 32, { ...uhd, sourcePixels })).toBe(4);
		expect(segmentWorkerCount(16, 8, { sourcePixels: 1280 * 720 })).toBe(8);
	});

	it('opens copying workers for the memory and resolution there is', () => {
		const copying = (memoryGb?: number) => segmentWorkerLimits(16, memoryGb, true).total;
		expect([2, 4, 8, undefined, 16].map(copying)).toEqual([1, 2, 8, 8, 12]);

		// Hardware encoding leaves CPU slots for concurrent copying workers.
		const hwMixed = segmentWorkerLimits(16, 8, true, { hardware: true });
		expect(hwMixed.encoding).toBe(4);
		expect(hwMixed.total).toBe(8);

		// 4K copying also respects memory limits.
		const uhdMixed = segmentWorkerLimits(16, 8, true, {
			width: 3840,
			height: 2160
		});
		expect(uhdMixed.encoding).toBe(2);
		expect(uhdMixed.total).toBeLessThanOrEqual(3);
	});

	it('prefers clip cuts with zero warm-up and aligns mid-clip cuts to source key frames', () => {
		const fps = 30;
		const keyframes = Array.from({ length: 30 }, (_, i) => i * 2);
		const media = [makeMedia('m0', { fps, keyframeTimestamps: keyframes })];
		// Four 10-second clips, each starting off a keyframe.
		const items = [0, 1, 2, 3].map((i) =>
			makeVideoItem(`c${i}`, {
				from: i * 300,
				durationInFrames: 300,
				sourceStart: Math.round((1.3 + i * 13) * fps),
				sourceFps: fps
			})
		);
		const project = makeProject({ fps, duration: 40, items });
		const segments = planVideoSegments([{ firstFrame: 0, frameCount: 1200 }], fps, 8, {
			project,
			media,
			startFrame: 0,
			bitrate: 12_000_000
		});

		expect(segments).toHaveLength(8);
		const starts = segments.map((s) => s.firstFrame);
		// Every clip boundary (300, 600, 900) is chosen as a segment start with zero warm-up.
		for (const cut of [300, 600, 900]) {
			const seg = segments.find((s) => s.firstFrame === cut);
			expect(seg).toBeDefined();
			expect(seg!.warmUpFrames).toBe(WARM_UP_FRAMES_AFTER_CUT);
		}
		// Every mid-clip segment starts decoding at or right after a source key frame.
		for (const seg of segments) {
			if (seg.firstFrame === 0 || [300, 600, 900].includes(seg.firstFrame)) continue;
			expect(seg.warmUpFrames).toBe(WARM_UP_FRAMES);
			const decodeStart = seg.firstFrame - seg.warmUpFrames!;
			const clip = items.find(
				(item) => decodeStart >= item.from && decodeStart < item.from + item.durationInFrames
			)!;
			const srcTime = frameToSourceSeconds(clip, decodeStart, fps);
			const prevKf = keyframes.filter((t) => t <= srcTime + 1e-6).at(-1)!;
			expect(srcTime - prevKf).toBeLessThan(1 / fps + 1e-6);
		}
		expect(starts[0]).toBe(0);
	});

	it('keeps warm-up across transitions and mid-clip boundaries after copied stretches', () => {
		const fps = 30;
		const keyframes = Array.from({ length: 30 }, (_, i) => i * 2);
		const media = [makeMedia('m0', { fps, keyframeTimestamps: keyframes })];
		const items = [
			makeVideoItem('a', { from: 0, durationInFrames: 240, sourceStart: 0 }),
			makeVideoItem('b', {
				from: 240,
				durationInFrames: 240,
				sourceStart: 300
			})
		];
		const transitions: TimelineTransition[] = [
			{
				id: 't1',
				type: 'crossfade',
				fromItemId: 'a',
				toItemId: 'b',
				durationInFrames: 18
			}
		];
		const project = makeProject({ fps, duration: 16, items, transitions });

		// A dissolve spans frame 240, so starting an encoded piece there must keep warm-up.
		const withDissolve = planVideoSegments(
			[
				{
					firstFrame: 0,
					frameCount: 240,
					splice: {
						itemId: 'a',
						mediaId: 'm0',
						input: 1,
						groups: [{ start: 0, advances: Array(240).fill(true) }]
					}
				},
				{ firstFrame: 240, frameCount: 240 }
			],
			fps,
			2,
			{ project, media, startFrame: 0 }
		);
		const afterCopy = withDissolve.find((s) => s.firstFrame === 240)!;
		expect(afterCopy.warmUpFrames).toBe(WARM_UP_FRAMES_AFTER_COPY);

		// Mid-clip encoded piece after a copied stretch also keeps WARM_UP_FRAMES_AFTER_COPY.
		const singleClipProject = makeProject({
			fps,
			duration: 10,
			items: [
				makeVideoItem('only', {
					from: 0,
					durationInFrames: 300,
					sourceStart: 0
				})
			]
		});
		const midCopy = planVideoSegments(
			[
				{
					firstFrame: 0,
					frameCount: 120,
					splice: {
						itemId: 'only',
						mediaId: 'm0',
						input: 1,
						groups: [{ start: 0, advances: Array(120).fill(true) }]
					}
				},
				{ firstFrame: 120, frameCount: 180 }
			],
			fps,
			2,
			{ project: singleClipProject, media, startFrame: 0 }
		);
		expect(midCopy.find((s) => s.firstFrame === 120)!.warmUpFrames).toBe(WARM_UP_FRAMES_AFTER_COPY);
	});

	it('weighs stacked clips by pixel count so a 1440p long-GOP layer drives keyframe alignment', () => {
		const fps = 30;
		const screenKfs = Array.from({ length: 12 }, (_, i) => i * 4); // 4s GOP, 2560x1440
		const camKfs = Array.from({ length: 60 }, (_, i) => i * 1.02); // ~1s GOP, 1920x1080
		const media = [
			makeMedia('screen', {
				width: 2560,
				height: 1440,
				fps,
				keyframeTimestamps: screenKfs
			}),
			makeMedia('cam', {
				width: 1920,
				height: 1080,
				fps,
				keyframeTimestamps: camKfs
			})
		];
		const items = [
			makeVideoItem('screen', {
				trackId: 'v1',
				mediaId: 'screen',
				from: 0,
				durationInFrames: 1140,
				sourceStart: 6,
				sourceWidth: 2560,
				sourceHeight: 1440
			}),
			makeVideoItem('cam', {
				trackId: 'v0',
				mediaId: 'cam',
				from: 0,
				durationInFrames: 1140,
				sourceStart: 600,
				sourceWidth: 1920,
				sourceHeight: 1080
			})
		];
		const project = makeProject({
			fps,
			duration: 38,
			tracks: [makeTrack('v0', 0), makeTrack('v1', 1)],
			items
		});
		const segments = planVideoSegments([{ firstFrame: 0, frameCount: 1140 }], fps, 8, {
			project,
			media,
			startFrame: 0,
			bitrate: 10_000_000
		});
		// Every interior split stays within a couple of frames of a 4s 1440p keyframe (shifting
		// slightly only when doing so also lands on a 1080p keyframe and cuts combined seek waste).
		expect(segments.length).toBeGreaterThanOrEqual(5);
		let totalScreenSeekFrames = 0;
		for (const seg of segments.slice(1)) {
			const decodeStart = seg.firstFrame - (seg.warmUpFrames ?? 0);
			const srcTime = frameToSourceSeconds(items[0]!, decodeStart, fps);
			const prevKf = screenKfs.filter((t) => t <= srcTime + 1e-6).at(-1)!;
			const gapFrames = (srcTime - prevKf) * fps;
			expect(gapFrames).toBeLessThan(8);
			totalScreenSeekFrames += gapFrames;
		}
		// Unaligned 4s splits would waste >900 1440p frames; pixel-weighted alignment wastes almost none.
		expect(totalScreenSeekFrames).toBeLessThan(30);
	});

	it('falls back cleanly when keyframe metadata is missing or sparse and cuts long tails smaller', () => {
		const fps = 30;
		// Sparse keyframes (30s apart) on a 180s timeline.
		const media = [
			makeMedia('sparse', {
				fps,
				duration: 200,
				keyframeTimestamps: [0, 30, 60]
			})
		];
		const items = [
			makeVideoItem('long', {
				mediaId: 'sparse',
				from: 0,
				durationInFrames: 180 * fps
			})
		];
		const project = makeProject({ fps, duration: 180, items });
		const segments = planVideoSegments([{ firstFrame: 0, frameCount: 180 * fps }], fps, 8, {
			project,
			media,
			startFrame: 0,
			bitrate: 16_000_000
		});
		// Long body runs keep split count low while tail segments shrink for a balanced finish.
		expect(segments.length).toBeLessThan(20);
		const firstDuration = segments[0]!.frameCount / fps;
		const lastDuration = segments.at(-1)!.frameCount / fps;
		expect(firstDuration).toBeGreaterThan(10);
		expect(lastDuration).toBeLessThan(firstDuration);
	});

	it('covers every frame exactly once in order across 120 random timelines', () => {
		const rng = mulberry32(0x5eed1234);
		const fpsChoices = [24, 25, 30_000 / 1001, 30, 50, 60];

		for (let trial = 0; trial < 120; trial++) {
			const fps = fpsChoices[Math.floor(rng() * fpsChoices.length)]!;
			const totalFrames = 1 + Math.floor(rng() * Math.round(fps * 120));
			const startFrame = Math.floor(rng() * 120);
			const workers = 1 + Math.floor(rng() * 10);
			const trackCount = 1 + Math.floor(rng() * 3);
			const tracks = Array.from({ length: trackCount }, (_, order) =>
				makeTrack(`v${order}`, order, order === 0 || rng() > 0.15)
			);

			const mediaCount = 1 + Math.floor(rng() * 4);
			const media: MediaMetadata[] = [];
			for (let m = 0; m < mediaCount; m++) {
				const kfMode = Math.floor(rng() * 4);
				let kfs: number[] | undefined;
				if (kfMode === 0) {
					const gop = 0.5 + rng() * 6;
					kfs = Array.from({ length: Math.ceil(300 / gop) }, (_, i) => i * gop);
				} else if (kfMode === 1) {
					kfs = undefined; // missing metadata
				} else if (kfMode === 2) {
					kfs = [0, 45]; // sparse metadata
				} else {
					kfs = [10, 0, 5, Number.NaN, -1, 5]; // messy unsorted metadata
				}
				const is4k = rng() < 0.25;
				media.push(
					makeMedia(`m${m}`, {
						width: is4k ? 3840 : 1920,
						height: is4k ? 2160 : 1080,
						fps: rng() < 0.3 ? 353 / 12 : fps,
						duration: 300,
						keyframeTimestamps: kfs
					})
				);
			}

			const items: TimelineItem[] = [];
			const transitions: TimelineTransition[] = [];
			for (let t = 0; t < trackCount; t++) {
				let cursor = startFrame;
				const endLimit = startFrame + totalFrames;
				let prevItem: TimelineItem | null = null;
				while (cursor < endLimit) {
					if (rng() < 0.15) {
						cursor += 1 + Math.floor(rng() * Math.round(fps * 2));
						prevItem = null;
						continue;
					}
					const dur = Math.min(endLimit - cursor, 1 + Math.floor(rng() * Math.round(fps * 18)));
					const kind = rng();
					let item: TimelineItem;
					if (kind < 0.7) {
						const mId = `m${Math.floor(rng() * mediaCount)}`;
						const m = media.find((x) => x.id === mId)!;
						item = makeVideoItem(`it-${t}-${items.length}`, {
							trackId: `v${t}`,
							mediaId: mId,
							from: cursor,
							durationInFrames: dur,
							sourceStart: Math.floor(rng() * 600),
							sourceFps: m.fps,
							sourceWidth: m.width,
							sourceHeight: m.height,
							speed: rng() < 0.15 ? 0.5 + rng() * 1.5 : 1,
							isReversed: rng() < 0.1
						});
					} else if (kind < 0.85) {
						item = {
							id: `it-${t}-${items.length}`,
							type: 'image',
							trackId: `v${t}`,
							mediaId: 'img',
							from: cursor,
							durationInFrames: dur,
							label: 'img'
						};
					} else {
						item = {
							id: `it-${t}-${items.length}`,
							type: 'text',
							trackId: `v${t}`,
							from: cursor,
							durationInFrames: dur,
							label: 'txt',
							text: 'caption'
						};
					}
					items.push(item);
					if (prevItem && prevItem.type === 'video' && item.type === 'video' && rng() < 0.2) {
						transitions.push({
							id: `tr-${transitions.length}`,
							type: 'crossfade',
							fromItemId: prevItem.id,
							toItemId: item.id,
							durationInFrames: Math.min(
								18,
								Math.floor(dur / 2),
								Math.floor(prevItem.durationInFrames / 2)
							)
						});
					}
					prevItem = item;
					cursor += dur;
				}
			}

			// Build random mixed copy + encode pieces covering [0, totalFrames).
			const pieces: ExportPiece[] = [];
			let pos = 0;
			while (pos < totalFrames) {
				const rem = totalFrames - pos;
				const len = rem <= 30 ? rem : Math.min(rem, 1 + Math.floor(rng() * Math.round(fps * 25)));
				if (rng() < 0.3 && len >= 30) {
					const groups: SpliceGroup[] = [];
					let left = len;
					let g = 0;
					while (left > 0) {
						const gLen = Math.min(left, 30);
						groups.push({ start: g++, advances: Array(gLen).fill(true) });
						left -= gLen;
					}
					pieces.push({
						firstFrame: pos,
						frameCount: len,
						splice: { itemId: 's', mediaId: 'm0', input: 1, groups }
					});
				} else {
					pieces.push({ firstFrame: pos, frameCount: len });
				}
				pos += len;
			}

			const project = makeProject({
				fps,
				duration: (startFrame + totalFrames) / fps,
				tracks,
				items,
				transitions
			});
			const segments = planVideoSegments(pieces, fps, workers, {
				project,
				media,
				startFrame,
				bitrate: 10_000_000
			});

			let expectedNext = 0;
			for (let idx = 0; idx < segments.length; idx++) {
				const seg = segments[idx]!;
				expect(seg.index).toBe(idx);
				expect(seg.firstFrame).toBe(expectedNext);
				expect(seg.frameCount).toBeGreaterThan(0);
				expect(Number.isInteger(seg.firstFrame)).toBe(true);
				expect(Number.isInteger(seg.frameCount)).toBe(true);
				if (!seg.splice) {
					const wu = seg.warmUpFrames ?? 0;
					expect(wu).toBeGreaterThanOrEqual(0);
					expect(wu).toBeLessThanOrEqual(seg.firstFrame);
					expect(wu).toBeLessThan(KEY_FRAME_SECONDS * fps);
				}
				expectedNext += seg.frameCount;
			}
			expect(expectedNext).toBe(totalFrames);
		}
	});

	it('writes segments in order and does not run far ahead of an unfinished one', async () => {
		const { workers, written, done } = start(200, 2);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		// Worker 0 holds segment 0 while worker 1 keeps finishing later ones.
		while (workers[1]!.asked.length < 10) {
			const before = workers[1]!.asked.length;
			workers[1]!.finish();
			await settle();
			if (workers[1]!.asked.length === before) break;
		}
		expect(written).toEqual([]);
		expect(workers[1]!.asked.map((segment) => segment.index)).toEqual([1, 2, 3]);
		workers[0]!.finish();
		await settle();
		expect(written).toEqual([0, 1, 2, 3]);
		for (let round = 0; round < 20 && written.length < 20; round++) {
			for (const worker of workers)
				if (!written.includes(worker.asked.at(-1)!.index)) worker.finish();
			await settle();
		}
		await done;
		expect(written).toEqual([...Array(20).keys()]);
		expect(workers.every((worker) => worker.terminated)).toBe(true);
	});

	it('copies beside the encoders instead of leaving copies for the end', async () => {
		const copy = {
			itemId: 'a',
			mediaId: 'm',
			input: 1,
			groups: [{ start: 0, advances: Array(60).fill(true) }]
		};
		const pieces = [0, 60, 120, 180, 240].map((firstFrame) => ({
			firstFrame,
			frameCount: 60,
			splice: firstFrame === 180 ? copy : undefined
		}));
		const controller = new AbortController();
		const { workers, done } = start(10, 3, {
			pieces,
			encoding: 2,
			signal: controller.signal
		});
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		expect(workers.map(({ asked }) => asked.map(({ splice }) => splice !== undefined))).toEqual([
			[false],
			[false],
			[true]
		]);
		// No third one encodes while two do.
		workers[2]!.finish();
		await settle();
		expect(workers[2]!.asked).toHaveLength(1);
		workers[0]!.finish();
		await settle();
		expect(workers.flatMap(({ asked }) => asked)).toHaveLength(4);
		controller.abort();
		await expect(done).rejects.toThrow();
	});

	it('dispatches long expensive segments before short ones while keeping head-of-line moving', async () => {
		const fps = 30;
		const project = makeProject({
			fps,
			duration: 24,
			items: [
				makeVideoItem('short0', { from: 0, durationInFrames: 60 }),
				makeVideoItem('short1', { from: 60, durationInFrames: 60 }),
				makeVideoItem('long2', { from: 120, durationInFrames: 300 }),
				makeVideoItem('long3', { from: 420, durationInFrames: 300 })
			]
		});
		const pieces: ExportPiece[] = [
			{ firstFrame: 0, frameCount: 60 },
			{ firstFrame: 60, frameCount: 60 },
			{ firstFrame: 120, frameCount: 300 },
			{ firstFrame: 420, frameCount: 300 }
		];
		const workers: FakeWorker[] = [];
		const openWorker: OpenSegmentWorker = (_job, emit) => {
			const worker = new FakeWorker(emit);
			workers.push(worker);
			return worker;
		};
		const job: VideoSegmentJob = {
			project,
			settings: {
				format: 'mp4',
				codec: 'avc',
				bitrate: 10_000_000,
				width: 1920,
				height: 1080,
				startFrame: 0,
				burnSubtitles: false
			},
			pieces,
			totalFrames: 720,
			onProgress: vi.fn()
		};
		const written: number[] = [];
		const done = (async () => {
			for await (const seg of encodeSegmentsInWorkers(job, { total: 2, encoding: 2 }, openWorker)) {
				written.push(seg.index);
			}
		})();

		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		// Worker 0 takes head-of-line segment 0; worker 1 skips short segment 1 to start long segment 2 first.
		expect(workers[0]!.asked[0]!.index).toBe(0);
		expect(workers[1]!.asked[0]!.frameCount).toBeGreaterThan(60);

		for (let step = 0; step < 20; step++) {
			let progressed = false;
			for (const worker of workers) {
				const last = worker.asked.at(-1);
				if (last && !written.includes(last.index)) {
					worker.finish();
					progressed = true;
				}
			}
			await settle();
			if (!progressed) break;
		}
		await done;
		expect(written.length).toBeGreaterThanOrEqual(4);
		expect(written).toEqual([...Array(written.length).keys()]);
	});

	it('pauses lookahead when finished packets reach the memory ceiling', async () => {
		const { workers, written, done } = start(200, 2);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		// Worker 0 stalls on segment 0 while worker 1 returns a huge 200 MB segment 1.
		workers[1]!.finish('avc1', 200 * 1024 * 1024);
		await settle();
		// Byte ceiling prevents worker 1 from queueing segment 2 until segment 0 drains.
		expect(workers[1]!.asked.map((s) => s.index)).toEqual([1]);
		workers[0]!.finish('avc1', 1024);
		await settle();
		expect(written).toEqual([0, 1]);
		expect(workers[1]!.asked.length).toBeGreaterThan(1);
		for (let round = 0; round < 30 && written.length < 20; round++) {
			for (const worker of workers) {
				const last = worker.asked.at(-1);
				if (last && !written.includes(last.index)) worker.finish();
			}
			await settle();
		}
		await done;
		expect(written).toEqual([...Array(20).keys()]);
	});

	it('gives the segment of a failed worker to the others without moving progress back', async () => {
		const { workers, written, done, onProgress } = start(16, 2);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		const lost = workers[1]!.asked[0]!;
		for (let frame = 0; frame < 5; frame++) workers[1]!.emit({ type: 'segment-frame' });
		workers[1]!.emit({ type: 'error', error: 'Encoder creation error' });
		expect(workers[1]!.terminated).toBe(true);
		for (let index = 0; index < 4; index++) {
			workers[0]!.emit({ type: 'segment-frame' });
			workers[0]!.finish();
			await settle();
		}
		await done;
		expect(workers[0]!.asked.map((segment) => segment.index)).toContain(lost.index);
		expect(written).toEqual([0, 1, 2, 3]);
		const reports = onProgress.mock.calls.map(([frames]) => frames);
		expect(reports).toEqual([...reports].sort((left, right) => left - right));
	});

	it('reports the failure once no worker is left', async () => {
		const { workers, done } = start(16, 2);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		for (const worker of workers) worker.emit({ type: 'error', error: 'Source is missing' });
		await expect(done).rejects.toThrow('Source is missing');
	});

	it('refuses to join encoders that describe their streams differently', async () => {
		const { workers, done } = start(16, 2);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		workers[0]!.finish('avc1.640028');
		workers[1]!.finish('avc1.42001f');
		await expect(done).rejects.toThrow('WORKER_RUNTIME_ERROR:encoder-settings-differ');
		expect(workers.every((worker) => worker.terminated)).toBe(true);
	});

	it('stops every worker when the export is cancelled', async () => {
		const controller = new AbortController();
		const { workers, done } = start(60, 3, { signal: controller.signal });
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		controller.abort();
		await expect(done).rejects.toMatchObject({ name: 'AbortError' });
		expect(workers).toHaveLength(3);
		expect(workers.every((worker) => worker.terminated)).toBe(true);
	});

	it('plans static holds in long zero-warmup segments and aligns probe pieces to source keyframes', () => {
		const staticSegs = planVideoSegments(
			[{ firstFrame: 0, frameCount: 1800, damage: 'static' }],
			30,
			8
		);
		expect(staticSegs).toHaveLength(2);
		expect(staticSegs.every((s) => s.damage === 'static' && s.warmUpFrames === 0)).toBe(true);
		expect(staticSegs.reduce((sum, s) => sum + s.frameCount, 0)).toBe(1800);

		const keyframes = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36];
		const media = [
			makeMedia('screen', {
				width: 2560,
				height: 1440,
				fps: 30,
				keyframeTimestamps: keyframes
			})
		];
		const item: TimelineItem = {
			id: 'scr',
			type: 'video',
			trackId: 'v0',
			mediaId: 'screen',
			label: 'Screen',
			from: 0,
			durationInFrames: 1140,
			sourceStart: 6,
			sourceEnd: 1146,
			sourceFps: 30
		};
		const project: Project = {
			id: 'probe-plan',
			name: 'probe-plan',
			description: '',
			createdAt: 0,
			updatedAt: 0,
			duration: 38,
			metadata: { width: 1920, height: 1080, fps: 30 },
			timeline: {
				tracks: [makeTrack('v0', 0)],
				items: [item],
				transitions: []
			}
		};
		const probeSegs = planVideoSegments(
			[{ firstFrame: 0, frameCount: 1140, damage: 'probe' }],
			30,
			6,
			{
				project,
				media,
				startFrame: 0,
				width: 1920,
				height: 1080,
				bitrate: 10_000_000
			}
		);
		expect(probeSegs.length).toBeGreaterThan(1);
		expect(probeSegs.every((s) => s.damage === 'probe')).toBe(true);
		// Every interior cut starts decoding on a 4-second source keyframe (accounting for warm-up).
		for (const seg of probeSegs.slice(1)) {
			const srcTime = frameToSourceSeconds(item, seg.firstFrame - (seg.warmUpFrames ?? 0), 30);
			const nearest = keyframes.reduce((best, k) =>
				Math.abs(k - srcTime) < Math.abs(best - srcTime) ? k : best
			);
			expect(Math.abs(srcTime - nearest)).toBeLessThan(0.05);
		}
		const partialSegs = planVideoSegments(
			[{ firstFrame: 0, frameCount: 1140, damage: 'partial' }],
			30,
			6,
			{
				project,
				media,
				startFrame: 0,
				width: 1920,
				height: 1080,
				bitrate: 10_000_000
			}
		);
		expect(partialSegs.every((s) => s.damage === 'partial' && s.warmUpFrames === 0)).toBe(true);
	});

	it('caps worker count for lightweight static-hold exports', async () => {
		const { workers, done } = start(1800, 8, {
			pieces: [{ firstFrame: 0, frameCount: 1800, damage: 'static' }]
		});
		// 1800 static frames have low work cost (90), so only 1 worker is opened instead of 8.
		expect(workers).toHaveLength(1);
		const worker = workers[0]!;
		worker.emit({ type: 'segment-ready' });
		for (let i = 0; i < 2; i++) {
			const seg = worker.asked.at(-1)!;
			worker.emit({
				type: 'segment-encoded',
				segment: {
					index: seg.index,
					encodedFrames: 1,
					decoderConfig: { codec: 'avc1.640028' },
					packets: []
				}
			});
		}
		await done;
		expect(worker.terminated).toBe(true);
	});

	it('coalesces adjacent encoded segments for few hardware encoders while preserving splices', () => {
		const raw: VideoSegment[] = [
			{ index: 0, firstFrame: 0, frameCount: 150, warmUpFrames: 0 },
			{ index: 1, firstFrame: 150, frameCount: 150, warmUpFrames: 3 },
			{ index: 2, firstFrame: 300, frameCount: 150, warmUpFrames: 3 },
			{ index: 3, firstFrame: 450, frameCount: 150, warmUpFrames: 3 },
			{
				index: 4,
				firstFrame: 600,
				frameCount: 150,
				splice: { itemId: 's', mediaId: 'm', input: 1, groups: [] }
			},
			{ index: 5, firstFrame: 750, frameCount: 150, warmUpFrames: 4 },
			{ index: 6, firstFrame: 900, frameCount: 150, warmUpFrames: 3 }
		];
		const costs = raw.map((s) => s.frameCount + (s.warmUpFrames ?? 0));
		const { segments } = coalesceHardwareSegments(raw, costs, {
			fps: 30,
			bitrate: 10_000_000,
			hwWorkers: 2,
			flushCostFrames: 24
		});
		expect(segments.length).toBeLessThan(raw.length);
		expect(segments.filter((s) => s.splice)).toHaveLength(1);
		let cursor = 0;
		for (const segment of segments) {
			expect(segment.firstFrame).toBe(cursor);
			cursor += segment.frameCount;
		}
		expect(cursor).toBe(1050);
	});

	it('isolates copy-only workers from hardware encoded segments and aggregates timing', async () => {
		const workerAssignments: Array<{
			index: number;
			segments: VideoSegment[];
		}> = [];
		const open: OpenSegmentWorker = (_job, onEvent, workerIndex = 0) => {
			const segments: VideoSegment[] = [];
			const record = { index: workerIndex, segments };
			workerAssignments.push(record);
			queueMicrotask(() => onEvent({ type: 'segment-ready' }));
			return {
				encode: (segment) => {
					record.segments.push(segment);
					const timing = emptySegmentTimingStats();
					if (segment.splice) timing.copiedFrames = segment.frameCount;
					else timing.hwEncodedFrames = segment.frameCount;
					queueMicrotask(() =>
						onEvent({
							type: 'segment-encoded',
							segment: {
								index: segment.index,
								encodedFrames: segment.splice ? 0 : segment.frameCount,
								decoderConfig: { codec: 'avc1.640028' },
								packets: [],
								timing
							}
						})
					);
				},
				terminate: () => {}
			};
		};

		let totalHwFrames = 0;
		let totalCopiedFrames = 0;
		const pieces = [
			{ firstFrame: 0, frameCount: 180 },
			{
				firstFrame: 180,
				frameCount: 120,
				splice: {
					itemId: 'copy-1',
					mediaId: 'm1',
					input: 1,
					groups: [{ start: 0, advances: Array(120).fill(true) }]
				}
			},
			{ firstFrame: 300, frameCount: 180 },
			{
				firstFrame: 480,
				frameCount: 120,
				splice: {
					itemId: 'copy-2',
					mediaId: 'm1',
					input: 1,
					groups: [{ start: 4, advances: Array(120).fill(true) }]
				}
			}
		];
		const job: VideoSegmentJob = {
			project: makeProject({ fps: 30, duration: 20, items: [] }),
			settings: {
				format: 'mp4',
				codec: 'avc',
				bitrate: 10_000_000,
				width: 1920,
				height: 1080,
				startFrame: 0,
				burnSubtitles: true
			},
			totalFrames: 600,
			pieces,
			hardwareFlushCostFrames: 20,
			workerSettings: (index) => ({
				format: 'mp4',
				codec: 'avc',
				bitrate: 10_000_000,
				width: 1920,
				height: 1080,
				startFrame: 0,
				burnSubtitles: true,
				acceleration: index < 2 ? 'prefer-hardware' : 'prefer-software'
			}),
			onTiming: (stats) => {
				totalHwFrames += stats.hwEncodedFrames;
				totalCopiedFrames += stats.copiedFrames;
			},
			onProgress: () => {}
		};

		const output: number[] = [];
		for await (const seg of encodeSegmentsInWorkers(
			job,
			{ total: 4, encoding: 2, hwEncoding: 2 },
			open
		)) {
			output.push(seg.index);
		}
		expect(output.length).toBeGreaterThanOrEqual(4);
		expect(totalHwFrames).toBe(360);
		expect(totalCopiedFrames).toBe(240);
		for (const worker of workerAssignments.filter((w) => w.index >= 2)) {
			expect(worker.segments.every((s) => s.splice !== undefined)).toBe(true);
		}
	});

	it('stops hardware segment coalescing at static, partial, probe, and repeat piece borders', () => {
		const raw: VideoSegment[] = [
			{ index: 0, firstFrame: 0, frameCount: 120, warmUpFrames: 0 },
			{ index: 1, firstFrame: 120, frameCount: 120, warmUpFrames: 3 },
			{
				index: 2,
				firstFrame: 240,
				frameCount: 300,
				damage: 'static',
				warmUpFrames: 0
			},
			{ index: 3, firstFrame: 540, frameCount: 120, warmUpFrames: 3 },
			{ index: 4, firstFrame: 660, frameCount: 120, warmUpFrames: 3 },
			{
				index: 5,
				firstFrame: 780,
				frameCount: 120,
				damage: 'partial',
				warmUpFrames: 0
			},
			{
				index: 6,
				firstFrame: 900,
				frameCount: 120,
				damage: 'repeat',
				warmUpFrames: 3
			}
		];
		const costs = raw.map((s) => s.frameCount + (s.warmUpFrames ?? 0));
		const { segments } = coalesceHardwareSegments(raw, costs, {
			fps: 30,
			bitrate: 10_000_000,
			hwWorkers: 2,
			flushCostFrames: 24
		});
		expect(segments.map((s) => [s.firstFrame, s.frameCount, s.damage ?? 'plain'])).toEqual([
			[0, 240, 'plain'],
			[240, 300, 'static'],
			[540, 240, 'plain'],
			[780, 120, 'partial'],
			[900, 120, 'repeat']
		]);
		expect(segments.map((s) => s.index)).toEqual([0, 1, 2, 3, 4]);
	});

	it('re-dispatches failed copy-only splice segments to an encoding worker and terminates idle copy workers early', async () => {
		interface WorkerRecord {
			index: number;
			asked: VideoSegment[];
			terminated: boolean;
			emit: (event: SegmentWorkerEvent) => void;
		}
		const workers: WorkerRecord[] = [];
		const open: OpenSegmentWorker = (_job, emit, workerIndex = 0) => {
			const record: WorkerRecord = {
				index: workerIndex,
				asked: [],
				terminated: false,
				emit
			};
			workers.push(record);
			return {
				encode: (seg) => record.asked.push(seg),
				terminate: () => {
					record.terminated = true;
				}
			};
		};
		const pieces: ExportPiece[] = [
			{ firstFrame: 0, frameCount: 120 },
			{
				firstFrame: 120,
				frameCount: 120,
				splice: {
					itemId: 's1',
					mediaId: 'm1',
					input: 1,
					groups: [{ start: 0, advances: Array(120).fill(true) }]
				}
			},
			{ firstFrame: 240, frameCount: 120 }
		];
		const job: VideoSegmentJob = {
			project: makeProject({ fps: 30, duration: 12, items: [] }),
			settings: {
				format: 'mp4',
				codec: 'avc',
				bitrate: 10_000_000,
				width: 1920,
				height: 1080,
				startFrame: 0,
				burnSubtitles: false
			},
			totalFrames: 360,
			pieces,
			workerSettings: (index) => ({
				format: 'mp4',
				codec: 'avc',
				bitrate: 10_000_000,
				width: 1920,
				height: 1080,
				startFrame: 0,
				burnSubtitles: false,
				copyOnly: index >= 1
			}),
			onProgress: vi.fn()
		};
		const written: number[] = [];
		const done = (async () => {
			for await (const seg of encodeSegmentsInWorkers(
				job,
				{ total: 2, encoding: 1, hwEncoding: 1 },
				open
			)) {
				written.push(seg.index);
			}
		})();

		for (const w of workers) w.emit({ type: 'segment-ready' });
		expect(workers[0]!.asked.map((s) => s.index)).toEqual([0]);
		expect(workers[1]!.asked.map((s) => s.index)).toEqual([1]);

		// Copy-only worker 1 cannot splice segment 1: it hands it back without `.splice`,
		// and terminates immediately since no spliced segments remain.
		workers[1]!.emit({ type: 'segment-splice-fallback', segmentIndex: 1 });
		await settle();
		expect(workers[1]!.terminated).toBe(true);

		// Encoding worker 0 finishes segment 0, then receives segment 1 without `.splice`, then segment 2.
		workers[0]!.emit({ type: 'segment-encoded', segment: encoded(0) });
		await settle();
		const fallbackSeg = workers[0]!.asked.at(-1)!;
		expect(fallbackSeg.index).toBe(1);
		expect(fallbackSeg.splice).toBeUndefined();
		workers[0]!.emit({ type: 'segment-encoded', segment: encoded(1) });
		await settle();
		workers[0]!.emit({ type: 'segment-encoded', segment: encoded(2) });
		await done;
		expect(written).toEqual([0, 1, 2]);
	});
});
