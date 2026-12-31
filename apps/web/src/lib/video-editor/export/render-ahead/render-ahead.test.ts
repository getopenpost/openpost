import { describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { ExportPiece, SpliceGroup } from '../splice-plan';
import type { Project, TimelineItem, TimelineTrack } from '../../project/types';
import type { EncodedVideoSegment, OpenSegmentWorker } from '../../media/render-segments';
import { planStableVideoSegments } from './stable-pieces';
import {
	decodeAudioPartsBinary,
	decodeVideoSegmentBinary,
	encodeAudioPartsBinary,
	encodeVideoSegmentBinary,
	RenderAheadPieceStore,
	type PieceStoreStorageAdapter
} from './piece-store';
import { backgroundWorkerCount, checkRenderAheadEnvironment } from './environment-guard';
import { RenderAheadController } from './controller.svelte';
import {
	createCachedSegmentEncoder,
	estimateRemainingExportSeconds,
	prepareExportPiecePlan
} from './cached-export';
import { createJoinState, StreamJoiner } from '../avc/stream-joiner';
import { partialEncoderDescription } from '../avc/partial-encoder';
import { joinedDecoderConfig } from '../../media/splice-job';

/** Minimal in-memory FileSystemDirectoryHandle implementation for fast deterministic store tests. */
class MemoryFileHandle {
	readonly kind = 'file' as const;
	bytes = new Uint8Array(0);
	constructor(readonly name: string) {}
	async getFile() {
		const copy = this.bytes.slice();
		return {
			size: copy.byteLength,
			text: async () => new TextDecoder().decode(copy),
			arrayBuffer: async () => copy.buffer
		};
	}
	async createWritable() {
		let next = new Uint8Array(0);
		return {
			write: async (data: string | BufferSource) => {
				if (data instanceof ArrayBuffer) next = new Uint8Array(data).slice();
				else if (ArrayBuffer.isView(data))
					next = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
				else next = new TextEncoder().encode(data);
			},
			close: async () => {
				this.bytes = next;
			}
		};
	}
}

class MemoryDirHandle {
	readonly kind = 'directory' as const;
	readonly children = new Map<string, MemoryDirHandle | MemoryFileHandle>();
	constructor(readonly name: string) {}
	async getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<MemoryDirHandle> {
		const existing = this.children.get(name);
		if (existing instanceof MemoryDirHandle) return existing;
		if (!opts?.create) throw new DOMException('Not found', 'NotFoundError');
		const created = new MemoryDirHandle(name);
		this.children.set(name, created);
		return created;
	}
	async getFileHandle(name: string, opts?: { create?: boolean }): Promise<MemoryFileHandle> {
		const existing = this.children.get(name);
		if (existing instanceof MemoryFileHandle) return existing;
		if (!opts?.create) throw new DOMException('Not found', 'NotFoundError');
		const created = new MemoryFileHandle(name);
		this.children.set(name, created);
		return created;
	}
	async removeEntry(name: string): Promise<void> {
		if (!this.children.has(name)) throw new DOMException('Not found', 'NotFoundError');
		this.children.delete(name);
	}
	async *entries(): AsyncIterableIterator<[string, MemoryDirHandle | MemoryFileHandle]> {
		for (const entry of this.children.entries()) yield entry;
	}
}

function makeMemoryStore(
	options: {
		quota?: number;
		usage?: number;
		appVersion?: string;
		maxPendingWriteBytes?: number;
		root?: MemoryDirHandle;
		withLock?: PieceStoreStorageAdapter['withLock'];
	} = {}
) {
	const root = options.root ?? new MemoryDirHandle('openpost-render-ahead-v1');
	let clock = 1_000;
	const adapter: PieceStoreStorageAdapter = {
		getRoot: async () => root,
		estimateQuota: async () => ({
			quota: options.quota ?? 10 * 1024 * 1024 * 1024,
			usage: options.usage ?? 0
		}),
		now: () => ++clock,
		withLock: options.withLock
	};
	return {
		root,
		store: new RenderAheadPieceStore(adapter, {
			appVersion: options.appVersion,
			maxPendingWriteBytes: options.maxPendingWriteBytes
		}),
		advanceClock: (ms: number) => (clock += ms)
	};
}

function makeEncodedSegment(
	index: number,
	firstFrame: number,
	frameCount: number,
	fps = 30,
	payloadBytes = 64
): EncodedVideoSegment {
	return {
		index,
		encodedFrames: frameCount,
		decoderConfig: {
			codec: 'avc1.640028',
			codedWidth: 1920,
			codedHeight: 1080,
			description: new Uint8Array([1, 100, 0, 40])
		},
		packets: Array.from({ length: Math.min(frameCount, 4) }, (_, i) => ({
			data: new Uint8Array(new ArrayBuffer(payloadBytes)).fill((i + 1) & 0xff),
			type: i === 0 ? ('key' as const) : ('delta' as const),
			timestamp: (firstFrame + i) / fps,
			duration: 1 / fps
		}))
	};
}

function makeTrack(id = 'v1', order = 0): TimelineTrack {
	return {
		id,
		name: id,
		kind: 'video',
		order,
		height: 64,
		visible: true,
		locked: false,
		muted: false,
		solo: false
	};
}

function makeVideo(
	id: string,
	from: number,
	durationInFrames: number,
	sourceStart = 0
): TimelineItem {
	return {
		id,
		type: 'video',
		trackId: 'v1',
		mediaId: 'm1',
		from,
		durationInFrames,
		label: id,
		sourceStart,
		sourceFps: 30,
		sourceWidth: 1920,
		sourceHeight: 1080
	};
}

function makeProject(items: TimelineItem[]): Project {
	const end = items.reduce((m, i) => Math.max(m, i.from + i.durationInFrames), 0);
	return {
		id: 'p1',
		name: 'Test',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: end / 30,
		metadata: { width: 1920, height: 1080, fps: 30 },
		timeline: { tracks: [makeTrack()], items, transitions: [] }
	};
}

describe('stable pieces', () => {
	const media: MediaMetadata[] = [
		{
			id: 'm1',
			storageType: 'handle',
			fileName: 'm1.mp4',
			fileSize: 5_000_000,
			mimeType: 'video/mp4',
			duration: 120,
			width: 1920,
			height: 1080,
			fps: 30,
			codec: 'avc',
			bitrate: 8_000_000,
			keyframeTimestamps: Array.from({ length: 60 }, (_, i) => i * 2),
			tags: ['video']
		}
	];

	it('keeps later piece boundaries shift-invariant when a clip is inserted before', () => {
		const originalItems = [makeVideo('a', 0, 300, 30), makeVideo('b', 300, 300, 360)];
		const p1 = makeProject(originalItems);
		const plan1 = planStableVideoSegments([{ firstFrame: 0, frameCount: 600 }], 30, {
			project: p1,
			media,
			startFrame: 0,
			bitrate: 8_000_000
		});

		const shift = 210; // Insert 7 s clip at the start.
		const shiftedItems = [
			makeVideo('intro', 0, shift, 900),
			makeVideo('a', shift, 300, 30),
			makeVideo('b', shift + 300, 300, 360)
		];
		const p2 = makeProject(shiftedItems);
		const plan2 = planStableVideoSegments([{ firstFrame: 0, frameCount: 600 + shift }], 30, {
			project: p2,
			media,
			startFrame: 0,
			bitrate: 8_000_000
		});

		const afterIntro = plan2.segments.filter((s) => s.firstFrame >= shift);
		expect(
			afterIntro.map((s) => ({
				first: s.firstFrame - shift,
				count: s.frameCount
			}))
		).toEqual(plan1.segments.map((s) => ({ first: s.firstFrame, count: s.frameCount })));
	});

	it('keeps later splice GOP buckets intact when front GOPs are trimmed off', () => {
		const groups: SpliceGroup[] = [0, 2, 4, 6, 8, 10].map((start) => ({
			start,
			advances: Array(60).fill(true)
		}));
		const full: ExportPiece[] = [
			{
				firstFrame: 0,
				frameCount: 360,
				splice: { itemId: 'a', mediaId: 'm1', input: 1, groups }
			}
		];
		const trimmed: ExportPiece[] = [
			{
				firstFrame: 0,
				frameCount: 300,
				splice: {
					itemId: 'a',
					mediaId: 'm1',
					input: 1,
					groups: groups.slice(1)
				}
			}
		];
		const sFull = planStableVideoSegments(full, 30).segments;
		const sTrim = planStableVideoSegments(trimmed, 30).segments;
		// Tail buckets [4,6] and [8,10] stay identical.
		expect(sTrim.slice(1).map((s) => s.splice!.groups.map((g) => g.start))).toEqual(
			sFull.slice(1).map((s) => s.splice!.groups.map((g) => g.start))
		);
	});
});

describe('piece store binary codec, corruption recovery, budget eviction, and scopes', () => {
	it('rebases timestamps on read and rejects corrupted bytes', async () => {
		const { store, root } = makeMemoryStore();
		const seg = makeEncodedSegment(0, 150, 90, 30, 128);
		await store.writeVideoSegment({
			scope: 'local',
			projectId: 'proj-a',
			hash: 'hash-1',
			segment: seg,
			firstFrame: 150,
			frameCount: 90,
			fps: 30,
			raw: true,
			kind: 'encode'
		});

		// Read back shifted to frame 450.
		const loaded = await store.readVideoSegment({
			scope: 'local',
			projectId: 'proj-a',
			hash: 'hash-1',
			targetIndex: 3,
			targetFirstFrame: 450,
			fps: 30,
			frameCount: 90
		});
		expect(loaded).not.toBeNull();
		expect(loaded!.segment.index).toBe(3);
		expect(loaded!.segment.packets[0]!.timestamp).toBeCloseTo(450 / 30, 6);
		expect(loaded!.segment.packets[1]!.timestamp).toBeCloseTo(451 / 30, 6);

		// Flip a byte inside the OPFS file -> CRC mismatch deletes the file and returns null.
		const scopeDir = await root.getDirectoryHandle('local');
		const projDir = await scopeDir.getDirectoryHandle('proj-a');
		const file = await projDir.getFileHandle('v-hash-1.seg');
		file.bytes[file.bytes.length - 1]! ^= 0xff;

		const corrupted = await store.readVideoSegment({
			scope: 'local',
			projectId: 'proj-a',
			hash: 'hash-1',
			targetIndex: 3,
			targetFirstFrame: 450,
			fps: 30,
			frameCount: 90
		});
		expect(corrupted).toBeNull();
		expect(await store.hasVideoSegment('local', 'proj-a', 'hash-1')).toBe(false);
	});

	it('never keeps a segment whose text was drawn without its font', async () => {
		const { store } = makeMemoryStore();
		const segment = {
			...makeEncodedSegment(0, 0, 60, 30, 64),
			fallbackFonts: true
		};
		const saved = await store.writeVideoSegment({
			scope: 'local',
			projectId: 'proj-a',
			hash: 'hash-font',
			segment,
			firstFrame: 0,
			frameCount: 60,
			fps: 30,
			raw: true,
			kind: 'encode'
		});
		expect(saved).toBe(false);
		expect(await store.hasVideoSegment('local', 'proj-a', 'hash-font')).toBe(false);
	});

	it('rejects segments from a different encoder configuration', async () => {
		const { store } = makeMemoryStore();
		const seg = makeEncodedSegment(0, 0, 60, 30, 64);
		await store.writeVideoSegment({
			scope: 'local',
			projectId: 'proj-a',
			hash: 'hash-enc',
			segment: seg,
			firstFrame: 0,
			frameCount: 60,
			fps: 30,
			raw: true,
			kind: 'encode',
			encoderConfigKey: 'avc1.old|00'
		});
		expect(await store.hasVideoSegment('local', 'proj-a', 'hash-enc', 'avc1.new|ff')).toBe(false);
		expect(
			await store.readVideoSegment({
				scope: 'local',
				projectId: 'proj-a',
				hash: 'hash-enc',
				targetIndex: 0,
				targetFirstFrame: 0,
				fps: 30,
				frameCount: 60,
				expectedEncoderConfigKey: 'avc1.new|ff'
			})
		).toBeNull();
	});

	it('round-trips encoded audio parts and rejects corruption', () => {
		const bytes = encodeAudioPartsBinary([
			{
				decoderConfig: {
					codec: 'mp4a.40.2',
					sampleRate: 48_000,
					numberOfChannels: 2,
					description: new Uint8Array([0x11, 0x90])
				},
				packets: [
					{
						data: new Uint8Array([1, 2, 3, 4]),
						timestamp: 0,
						duration: 1024 / 48_000
					}
				]
			}
		]);
		const decoded = decodeAudioPartsBinary(bytes);
		expect(decoded).toHaveLength(1);
		expect(decoded![0]!.decoderConfig?.codec).toBe('mp4a.40.2');
		expect([...decoded![0]!.packets[0]!.data]).toEqual([1, 2, 3, 4]);

		const bad = bytes.slice();
		bad[bad.length - 1]! ^= 1;
		expect(decodeAudioPartsBinary(bad)).toBeNull();

		// Also reject invalid video binary header.
		const badVideo = encodeVideoSegmentBinary({
			segment: makeEncodedSegment(0, 0, 30),
			firstFrame: 0,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode'
		});
		badVideo[0] = 0;
		expect(decodeVideoSegmentBinary(badVideo, 0, 0, 30, 30)).toBeNull();
	});

	it('evicts oldest projects first under quota budget and isolates cloud/local cleanup', async () => {
		// 50 KB quota -> 10% = 5 KB budget.
		const { store } = makeMemoryStore({ quota: 50_000, usage: 0 });
		const seg = makeEncodedSegment(0, 0, 30, 30, 600); // ~2.8 KB binary
		await store.writeVideoSegment({
			scope: 'cloud:ws-1',
			projectId: 'old-proj',
			hash: 'h1',
			segment: seg,
			firstFrame: 0,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode'
		});
		await store.writeVideoSegment({
			scope: 'local',
			projectId: 'new-proj',
			hash: 'h2',
			segment: seg,
			firstFrame: 0,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode'
		});
		const stats = await store.stats();
		expect(stats.totalBytes).toBeLessThanOrEqual(5_000);
		expect(stats.projects.map((p) => p.projectId)).toEqual(['new-proj']);

		// Add a cloud project with larger budget, then purge cloud scopes on sign-out -> local stays.
		const { store: s2 } = makeMemoryStore({ quota: 10_000_000, usage: 0 });
		await s2.writeVideoSegment({
			scope: 'local',
			projectId: 'local-1',
			hash: 'hl',
			segment: seg,
			firstFrame: 0,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode'
		});
		await s2.writeVideoSegment({
			scope: 'cloud:ws-1',
			projectId: 'cloud-1',
			hash: 'hc',
			segment: seg,
			firstFrame: 0,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode'
		});
		await s2.purgeCloudScopes();
		expect(await s2.hasVideoSegment('cloud:ws-1', 'cloud-1', 'hc')).toBe(false);
		expect(await s2.hasVideoSegment('local', 'local-1', 'hl')).toBe(true);
	});
});

describe('environment guards and idle/dialog controller', () => {
	it('blocks on <=4 cores, battery <30% discharging, data saver, and low free storage', async () => {
		const okProbe = {
			cores: () => 8,
			saveData: () => false,
			battery: async () => ({ charging: false, level: 0.8 }),
			storageEstimate: async () => ({ quota: 20e9, usage: 2e9 }),
			opfsAvailable: () => true
		};
		expect((await checkRenderAheadEnvironment(okProbe)).allowed).toBe(true);
		expect((await checkRenderAheadEnvironment({ ...okProbe, cores: () => 4 })).reason).toBe(
			'few-cores'
		);
		expect((await checkRenderAheadEnvironment({ ...okProbe, saveData: () => true })).reason).toBe(
			'data-saver'
		);
		expect(
			(
				await checkRenderAheadEnvironment({
					...okProbe,
					battery: async () => ({ charging: false, level: 0.25 })
				})
			).reason
		).toBe('low-battery');
		expect(
			(
				await checkRenderAheadEnvironment({
					...okProbe,
					battery: async () => ({ charging: true, level: 0.15 })
				})
			).allowed
		).toBe(true);
		expect(
			(
				await checkRenderAheadEnvironment({
					...okProbe,
					storageEstimate: async () => ({ quota: 1e9, usage: 0.95e9 })
				})
			).reason
		).toBe('low-storage');

		expect(backgroundWorkerCount(8, 4)).toBe(1);
		expect(backgroundWorkerCount(16, 8)).toBe(2);
	});

	it('waits until quiet, aborts immediately on interaction/playback, and boosts on dialog open', async () => {
		vi.useFakeTimers();
		try {
			const calls: Array<{ mode: 'idle' | 'dialog'; signal: AbortSignal }> = [];
			let busy = false;
			const controller = new RenderAheadController({
				quietMs: 2000,
				isEnabled: () => true,
				envProbe: {
					cores: () => 16,
					saveData: () => false,
					battery: async () => ({ charging: true, level: 1 }),
					storageEstimate: async () => ({ quota: 50e9, usage: 1e9 }),
					opfsAvailable: () => true
				},
				resolveTarget: async (project) => ({
					project,
					media: [],
					format: 'mp4',
					codec: 'avc',
					quality: 'standard',
					width: 1920,
					height: 1080,
					range: { startFrame: 0, endFrame: 300 },
					subtitleMode: 'none'
				}),
				runPass: async ({ mode, signal, onPieceSaved }) => {
					calls.push({ mode, signal });
					onPieceSaved?.();
					await new Promise<void>((resolve) => {
						signal.addEventListener('abort', () => resolve(), { once: true });
					});
					return {
						renderedVideoPieces: 1,
						skippedVideoPieces: 0,
						renderedAudio: false,
						skippedAudio: true
					};
				}
			});

			const detach = controller.attach({
				project: () => makeProject([makeVideo('a', 0, 300)]),
				media: () => [],
				workspaceId: () => undefined,
				isBusy: () => busy
			});

			// Busy during playback -> must not start.
			busy = true;
			await vi.advanceTimersByTimeAsync(2500);
			expect(calls).toHaveLength(0);

			// Stop playback -> starts after quiet period.
			busy = false;
			controller.noteActivity();
			await vi.advanceTimersByTimeAsync(2100);
			expect(calls).toHaveLength(1);
			expect(calls[0]!.mode).toBe('idle');
			expect(calls[0]!.signal.aborted).toBe(false);
			expect(controller.revision).toBe(1);

			// User interacts / playback starts -> immediately aborts idle pass.
			controller.preemptIdle();
			expect(calls[0]!.signal.aborted).toBe(true);

			// Opening the Export dialog boosts immediately in 'dialog' mode.
			const release = controller.boostDialog({
				project: makeProject([makeVideo('a', 0, 300)]),
				media: [],
				format: 'mp4',
				codec: 'avc',
				quality: 'high',
				width: 1920,
				height: 1080,
				range: { startFrame: 0, endFrame: 300 },
				subtitleMode: 'none'
			});
			await Promise.resolve();
			expect(calls).toHaveLength(2);
			expect(calls[1]!.mode).toBe('dialog');
			expect(calls[1]!.signal.aborted).toBe(false);

			// Starting a real export pauses dialog boost immediately.
			const resume = controller.pauseForExport();
			expect(calls[1]!.signal.aborted).toBe(true);
			resume();
			release();
			detach();
		} finally {
			vi.useRealTimers();
		}
	});

	it('shrinks the export time estimate proportionally as pieces become ready', () => {
		const noneReady = estimateRemainingExportSeconds({
			estimatedBytes: 40_000_000,
			durationSeconds: 40,
			totalFrames: 1200,
			missingFrames: 1200,
			audioReady: false,
			width: 1920,
			height: 1080,
			fps: 30
		});
		const halfReady = estimateRemainingExportSeconds({
			estimatedBytes: 40_000_000,
			durationSeconds: 40,
			totalFrames: 1200,
			missingFrames: 600,
			audioReady: false,
			width: 1920,
			height: 1080,
			fps: 30
		});
		const allReady = estimateRemainingExportSeconds({
			estimatedBytes: 40_000_000,
			durationSeconds: 40,
			totalFrames: 1200,
			missingFrames: 0,
			audioReady: true,
			width: 1920,
			height: 1080,
			fps: 30
		});
		expect(halfReady).toBeLessThan(noneReady);
		expect(allReady).toBeLessThan(halfReady);
		expect(allReady).toBeLessThan(1);
	});

	it('purges all old pieces on first open when the SvelteKit app build version changes', async () => {
		const root = new MemoryDirHandle('openpost-render-ahead-v1');
		const oldBuild = makeMemoryStore({ root, appVersion: 'build-v1' });
		await oldBuild.store.writeVideoSegment({
			scope: 'local',
			projectId: 'proj-old',
			hash: 'old-piece',
			segment: makeEncodedSegment(0, 0, 30, 30, 256),
			firstFrame: 0,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode'
		});
		expect((await oldBuild.store.stats()).projects).toHaveLength(1);

		const newBuild = makeMemoryStore({ root, appVersion: 'build-v2' });
		expect(await newBuild.store.hasVideoSegment('local', 'proj-old', 'old-piece')).toBe(false);
		expect((await newBuild.store.stats()).projects).toHaveLength(0);
		// Verify the old folder was actually deleted on disk, not just hidden in memory.
		expect(root.children.has('local')).toBe(false);
	});

	it('caps queued disk writes in RAM and stops saving when one run exceeds the storage budget', async () => {
		// 1. Pending RAM write cap: once queued bytes hit the cap, subsequent saves skip immediately.
		let releaseFirstWrite: (() => void) | null = null;
		const firstWriteBlocked = new Promise<void>((resolve) => {
			releaseFirstWrite = resolve;
		});
		let lockCalls = 0;
		const slowLock: PieceStoreStorageAdapter['withLock'] = async (_name, fn) => {
			lockCalls += 1;
			if (lockCalls === 1) await firstWriteBlocked;
			return fn();
		};
		const capped = makeMemoryStore({
			maxPendingWriteBytes: 4_000,
			withLock: slowLock
		});
		const firstSave = capped.store.writeVideoSegment({
			scope: 'local',
			projectId: 'p-cap',
			hash: 'seg-a',
			segment: makeEncodedSegment(0, 0, 30, 30, 500),
			firstFrame: 0,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode'
		});
		const secondSave = capped.store.writeVideoSegment({
			scope: 'local',
			projectId: 'p-cap',
			hash: 'seg-b',
			segment: makeEncodedSegment(1, 30, 30, 30, 500),
			firstFrame: 30,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode'
		});
		expect(await secondSave).toBe(false);
		releaseFirstWrite!();
		expect(await firstSave).toBe(true);
		expect(capped.store.queuedWriteBytes).toBe(0);

		// 2. Single-run project larger than budget: keeps early pieces and stops saving instead of self-evicting.
		// Budget = 10% of 55_000 = 5_500 bytes. Each piece (~2.5 KB) fits at most 2 pieces.
		const tight = makeMemoryStore({ quota: 55_000, usage: 0 });
		const runId = 'run-large';
		const w1 = await tight.store.writeVideoSegment({
			scope: 'local',
			projectId: 'huge',
			hash: 'p1',
			segment: makeEncodedSegment(0, 0, 30, 30, 500),
			firstFrame: 0,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode',
			runId
		});
		const w2 = await tight.store.writeVideoSegment({
			scope: 'local',
			projectId: 'huge',
			hash: 'p2',
			segment: makeEncodedSegment(1, 30, 30, 30, 500),
			firstFrame: 30,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode',
			runId
		});
		const w3 = await tight.store.writeVideoSegment({
			scope: 'local',
			projectId: 'huge',
			hash: 'p3',
			segment: makeEncodedSegment(2, 60, 30, 30, 500),
			firstFrame: 60,
			frameCount: 30,
			fps: 30,
			raw: true,
			kind: 'encode',
			runId
		});
		expect(w1).toBe(true);
		expect(w2).toBe(true);
		expect(w3).toBe(false);
		// Early pieces from the same run were NOT evicted!
		expect(await tight.store.hasVideoSegment('local', 'huge', 'p1')).toBe(true);
		expect(await tight.store.hasVideoSegment('local', 'huge', 'p2')).toBe(true);
		expect(await tight.store.hasVideoSegment('local', 'huge', 'p3')).toBe(false);
	});

	it('keeps manifest and budget accurate across two tabs and reconciles existing disk files on open', async () => {
		const root = new MemoryDirHandle('openpost-render-ahead-v1');
		// Shared cross-tab mutex simulating navigator.locks.
		let tail = Promise.resolve();
		const sharedLock: PieceStoreStorageAdapter['withLock'] = async <T>(
			_name: string,
			fn: () => Promise<T>
		): Promise<T> => {
			let result!: T;
			const next = tail.then(async () => {
				result = await fn();
			});
			tail = next.catch(() => undefined);
			await next;
			return result;
		};

		// Budget = 10% of 80_000 = 8_000 bytes.
		const tabA = makeMemoryStore({
			root,
			quota: 80_000,
			usage: 0,
			withLock: sharedLock
		});
		const tabB = makeMemoryStore({
			root,
			quota: 80_000,
			usage: 0,
			withLock: sharedLock
		});

		await Promise.all([
			tabA.store.writeVideoSegment({
				scope: 'local',
				projectId: 'proj-a',
				hash: 'ha1',
				segment: makeEncodedSegment(0, 0, 30, 30, 600),
				firstFrame: 0,
				frameCount: 30,
				fps: 30,
				raw: true,
				kind: 'encode'
			}),
			tabB.store.writeVideoSegment({
				scope: 'local',
				projectId: 'proj-b',
				hash: 'hb1',
				segment: makeEncodedSegment(0, 0, 30, 30, 600),
				firstFrame: 0,
				frameCount: 30,
				fps: 30,
				raw: true,
				kind: 'encode'
			})
		]);

		// Both tabs see BOTH projects in the shared manifest (neither clobbered the other!).
		const statsA = await tabA.store.stats();
		const statsB = await tabB.store.stats();
		expect(statsA.projects.map((p) => p.projectId).sort()).toEqual(['proj-a', 'proj-b']);
		expect(statsB.projects.map((p) => p.projectId).sort()).toEqual(['proj-a', 'proj-b']);
		expect(statsA.totalBytes).toBe(statsB.totalBytes);

		// Simulate an untracked file written directly on disk (e.g. a tab crashed before saving manifest).
		const orphanDir = await (
			await root.getDirectoryHandle('local', { create: true })
		).getDirectoryHandle('proj-orphan', { create: true });
		const orphanFile = await orphanDir.getFileHandle('v-orphan.seg', {
			create: true
		});
		const w = await orphanFile.createWritable();
		await w.write(new Uint8Array(2_000));
		await w.close();

		// Opening a fresh tab reconciles disk folders on open and counts the orphan file in totalBytes!
		const tabC = makeMemoryStore({
			root,
			quota: 80_000,
			usage: 0,
			withLock: sharedLock
		});
		const statsC = await tabC.store.stats();
		expect(statsC.projects.map((p) => p.projectId).sort()).toEqual([
			'proj-a',
			'proj-b',
			'proj-orphan'
		]);
		expect(statsC.totalBytes).toBe(statsA.totalBytes + 2_000);
	});

	it('skips idle planning when nothing changed and hands off matching in-flight dialog pieces to export', async () => {
		vi.useFakeTimers();
		try {
			const project = makeProject([makeVideo('a', 0, 300)]);
			let idleRuns = 0;
			let claimedCount = 0;
			let dialogSignal: AbortSignal | null = null;
			const deferredPiece = Promise.withResolvers<EncodedVideoSegment | null>();
			const controller = new RenderAheadController({
				quietMs: 2_000,
				isEnabled: () => true,
				envProbe: {
					cores: () => 8,
					saveData: () => false,
					battery: async () => ({ charging: true, level: 1 }),
					storageEstimate: async () => ({ quota: 20e9, usage: 1e9 }),
					opfsAvailable: () => true
				},
				resolveTarget: async (proj, media) => ({
					project: proj,
					media,
					format: 'mp4',
					codec: 'avc',
					quality: 'standard',
					width: 1920,
					height: 1080,
					range: { startFrame: 0, endFrame: 300 },
					subtitleMode: 'none'
				}),
				runPass: async (opts) => {
					if (opts.mode === 'idle') {
						idleRuns += 1;
						return {
							renderedVideoPieces: 0,
							skippedVideoPieces: 2,
							renderedAudio: false,
							skippedAudio: true
						};
					}
					dialogSignal = opts.signal;
					opts.onProgress?.({
						targetKey: `|${project.id}|mp4|avc|high|1920x1080|0-300|none`,
						totalPieces: 2,
						readyPieces: 1,
						totalFrames: 300,
						readyFrames: 150,
						audioReady: false
					});
					opts.registerHandoff?.({
						scope: 'local',
						projectId: project.id,
						claimInFlight: (wanted) => {
							if (!wanted.hashes.has('hash-seg-1')) return null;
							claimedCount += 1;
							return {
								pieces: new Map([['hash-seg-1', deferredPiece.promise]]),
								drainingWorkers: 1,
								abortDraining: () => opts.abortPass?.()
							};
						},
						abort: () => opts.abortPass?.()
					});
					await new Promise<void>((resolve) => {
						opts.signal.addEventListener('abort', () => resolve(), {
							once: true
						});
						void deferredPiece.promise.then(() => resolve());
					});
					return {
						renderedVideoPieces: 1,
						skippedVideoPieces: 1,
						renderedAudio: false,
						skippedAudio: true
					};
				}
			});

			const detach = controller.attach({
				project: () => project,
				media: () => [],
				workspaceId: () => undefined,
				isBusy: () => false
			});

			// 1. First quiet period runs idle pass once.
			await vi.advanceTimersByTimeAsync(2_100);
			expect(idleRuns).toBe(1);

			// 2. Pointer/hover activity without content changes must NOT re-plan on next quiet period.
			controller.noteActivity();
			await vi.advanceTimersByTimeAsync(2_500);
			expect(idleRuns).toBe(1);

			// 3. A real content edit triggers exactly one new idle pass.
			controller.noteContentChange();
			await vi.advanceTimersByTimeAsync(2_100);
			expect(idleRuns).toBe(2);

			// 4. Dialog boost pushes live progress directly and survives dialog close during handoff.
			const releaseDialog = controller.boostDialog({
				project,
				media: [],
				format: 'mp4',
				codec: 'avc',
				quality: 'high',
				width: 1920,
				height: 1080,
				range: { startFrame: 0, endFrame: 300 },
				subtitleMode: 'none'
			});
			await Promise.resolve();
			expect(controller.progress?.readyFrames).toBe(150);

			// Clicking Export calls prepareHandoffToExport(), closes the dialog, then begins export.
			controller.prepareHandoffToExport();
			releaseDialog();
			expect(dialogSignal!.aborted).toBe(false);

			const session = controller.beginExport({
				projectId: project.id,
				workspaceId: undefined
			});
			expect(dialogSignal!.aborted).toBe(false);
			const claimed = session.claimInFlight({
				scope: 'local',
				projectId: project.id,
				hashes: new Set(['hash-seg-1', 'hash-seg-2']),
				encoderConfigKey: undefined
			});
			expect(claimedCount).toBe(1);
			expect(claimed?.pieces.has('hash-seg-1')).toBe(true);
			expect(dialogSignal!.aborted).toBe(false);

			const expectedSeg = makeEncodedSegment(1, 150, 150);
			deferredPiece.resolve(expectedSeg);
			expect(await claimed!.pieces.get('hash-seg-1')).toBe(expectedSeg);
			session.release();

			// 5. Different settings abort the dialog pass instead of leaving it running.
			const releaseDialog2 = controller.boostDialog({
				project,
				media: [],
				format: 'mp4',
				codec: 'avc',
				quality: 'high',
				width: 1920,
				height: 1080,
				range: { startFrame: 0, endFrame: 300 },
				subtitleMode: 'none'
			});
			await Promise.resolve();
			const secondSignal = dialogSignal!;
			controller.prepareHandoffToExport();
			releaseDialog2();
			const mismatchSession = controller.beginExport({
				projectId: project.id,
				workspaceId: undefined
			});
			const noMatch = mismatchSession.claimInFlight({
				scope: 'local',
				projectId: project.id,
				hashes: new Set(['different-settings-hash']),
				encoderConfigKey: undefined
			});
			expect(noMatch).toBeNull();
			expect(secondSignal.aborted).toBe(true);
			mismatchSession.release();
			detach();
		} finally {
			vi.useRealTimers();
		}
	});

	it('defers OPFS writes during active export batches while serving immediate RAM reads', async () => {
		const { store, root } = makeMemoryStore();
		store.beginExportWriteBatch();
		const seg0 = makeEncodedSegment(0, 0, 90, 30, 512);
		const seg1 = makeEncodedSegment(1, 90, 90, 30, 512);
		const p0 = store.writeVideoSegment({
			scope: 'local',
			projectId: 'proj-batch',
			hash: 'batch-0',
			segment: seg0,
			firstFrame: 0,
			frameCount: 90,
			fps: 30,
			raw: true,
			kind: 'encode',
			runId: 'run-batch'
		});
		const p1 = store.writeVideoSegment({
			scope: 'local',
			projectId: 'proj-batch',
			hash: 'batch-1',
			segment: seg1,
			firstFrame: 90,
			frameCount: 90,
			fps: 30,
			raw: true,
			kind: 'encode',
			runId: 'run-batch'
		});
		// Nothing has touched OPFS yet while the export batch is open.
		expect(root.children.size).toBe(0);
		// Immediate back-to-back read-through still hits in RAM.
		expect(await store.hasVideoSegment('local', 'proj-batch', 'batch-0')).toBe(true);
		const readRam = await store.readVideoSegment({
			scope: 'local',
			projectId: 'proj-batch',
			hash: 'batch-0',
			targetIndex: 0,
			targetFirstFrame: 0,
			fps: 30,
			frameCount: 90
		});
		expect(readRam?.segment.packets.length).toBe(seg0.packets.length);

		store.endExportWriteBatch(0);
		expect(await Promise.all([p0, p1])).toEqual([true, true]);
		await store.flush();
		expect(store.queuedWriteBytes).toBe(0);
		const stats = await store.stats();
		expect(stats.projects).toHaveLength(1);
		expect(stats.projects[0]?.count).toBe(2);
	});

	it('keeps every piece of an export far larger than the RAM queue', async () => {
		const { store } = makeMemoryStore({ maxPendingWriteBytes: 16_000 });
		store.beginExportWriteBatch();
		const saves: Array<Promise<boolean>> = [];
		for (let index = 0; index < 40; index += 1) {
			saves.push(
				store.writeVideoSegment({
					scope: 'local',
					projectId: 'proj-long',
					hash: `long-${index}`,
					segment: makeEncodedSegment(index, index * 30, 30, 30, 500),
					firstFrame: index * 30,
					frameCount: 30,
					fps: 30,
					raw: true,
					kind: 'encode',
					runId: 'run-long'
				})
			);
			expect(store.queuedWriteBytes).toBeLessThanOrEqual(16_000);
			// Making the next piece takes longer than writing this one.
			await new Promise((resolve) => setTimeout(resolve, 1));
		}
		store.endExportWriteBatch(0);
		expect(await Promise.all(saves)).toEqual(saves.map(() => true));
	});

	it('preserves damage modes in stable pieces and caches already-joined damage segments without re-joining', async () => {
		const project = makeProject([makeVideo('a', 0, 600)]);
		const planned = planStableVideoSegments(
			[
				{ firstFrame: 0, frameCount: 450, damage: 'static' },
				{ firstFrame: 450, frameCount: 150, damage: 'partial' }
			],
			30,
			{ project, media: [], startFrame: 0, bitrate: 4_000_000 }
		);
		expect(planned.segments[0]).toMatchObject({
			firstFrame: 0,
			frameCount: 450,
			damage: 'static',
			warmUpFrames: 0
		});
		expect(planned.segments[1]).toMatchObject({
			firstFrame: 450,
			frameCount: 150,
			damage: 'partial',
			warmUpFrames: 0
		});

		const { store } = makeMemoryStore();
		const desc = partialEncoderDescription(1920, 1080);
		const join = [desc, desc];
		const joiner = new StreamJoiner(join);
		const joinedConfig = joinedDecoderConfig(joiner);
		let workerCalls = 0;

		const encoder = createCachedSegmentEncoder({
			workspaceId: 'ws-damage',
			quality: 'high',
			store,
			media: () => [],
			limitsFor: () => ({ total: 1, encoding: 1 }),
			openWorker: (_job, onEvent) => {
				queueMicrotask(() => onEvent({ type: 'segment-ready' }));
				return {
					encode(segment) {
						workerCalls += 1;
						queueMicrotask(() =>
							onEvent({
								type: 'segment-encoded',
								segment: {
									index: segment.index,
									encodedFrames: 2,
									joined: true,
									decoderConfig: joinedConfig,
									packets: [
										{
											data: new Uint8Array(new ArrayBuffer(32)).fill(7),
											type: 'key',
											timestamp: segment.firstFrame / 30,
											duration: 1 / 30
										}
									]
								}
							})
						);
					},
					terminate() {}
				};
			}
		});

		const job = {
			project,
			settings: {
				format: 'mp4' as const,
				codec: 'avc' as const,
				bitrate: 4_000_000,
				width: 1920,
				height: 1080,
				startFrame: 0,
				burnSubtitles: true,
				quality: 'high' as const,
				join,
				partialInput: 1,
				hardwareEncode: false
			},
			pieces: [{ firstFrame: 0, frameCount: 600, damage: 'static' as const }],
			totalFrames: 600,
			onProgress: () => undefined
		};

		const firstRun: EncodedVideoSegment[] = [];
		for await (const seg of encoder(job)) firstRun.push(seg);
		expect(workerCalls).toBe(1);
		expect(firstRun).toHaveLength(1);
		expect(firstRun[0]?.joined).toBe(true);
		await store.flush();

		// Second export reuses the stored already-joined damage segment without opening workers.
		const secondRun: EncodedVideoSegment[] = [];
		for await (const seg of encoder(job)) secondRun.push(seg);
		expect(workerCalls).toBe(1);
		expect(secondRun).toHaveLength(1);
		expect(secondRun[0]?.packets).toHaveLength(1);
	});

	it('reuses the pieces after an edit that adds one before them, and never repeats a picture id', async () => {
		const desc = partialEncoderDescription(1920, 1080);
		const join = [desc, desc];
		const joinedConfig = joinedDecoderConfig(new StreamJoiner(join));
		const { store } = makeMemoryStore();
		let rendered = 0;
		const encoder = createCachedSegmentEncoder({
			workspaceId: 'ws-shift',
			quality: 'high',
			store,
			media: () => [],
			limitsFor: () => ({ total: 1, encoding: 1 }),
			openWorker: (_job, onEvent) => {
				queueMicrotask(() => onEvent({ type: 'segment-ready' }));
				return {
					encode(segment) {
						rendered += 1;
						// The joiner has 128 picture ids to give to a piece.
						const id = createJoinState(segment.joinIndex).segment % 128;
						queueMicrotask(() =>
							onEvent({
								type: 'segment-encoded',
								segment: {
									index: segment.index,
									encodedFrames: 2,
									joined: true,
									decoderConfig: joinedConfig,
									packets: [
										{
											data: new Uint8Array(new ArrayBuffer(32)).fill(id),
											type: 'key',
											timestamp: segment.firstFrame / 30,
											duration: 1 / 30
										}
									]
								}
							})
						);
					},
					terminate() {}
				};
			}
		});
		const exportClips = async (sources: number[]) => {
			const clips = sources.map((source, i) => makeVideo(`c${source}`, i * 60, 60, source));
			const ids: number[] = [];
			for await (const piece of encoder({
				project: makeProject(clips),
				settings: {
					format: 'mp4',
					codec: 'avc',
					bitrate: 4_000_000,
					width: 1920,
					height: 1080,
					startFrame: 0,
					burnSubtitles: true,
					quality: 'high',
					join,
					partialInput: 1,
					hardwareEncode: false
				},
				pieces: clips.map((clip) => ({
					firstFrame: clip.from,
					frameCount: 60,
					damage: 'static' as const
				})),
				totalFrames: clips.length * 60,
				onProgress: () => undefined
			}))
				ids.push(piece.packets[0]!.data[0]!);
			await store.flush();
			expect(ids.filter((id, i) => id === ids[i - 1])).toEqual([]);
			return ids.length;
		};

		const sources = Array.from({ length: 200 }, (_, i) => 1_000 + i * 90);
		expect(await exportClips(sources)).toBe(200);
		expect(rendered).toBe(200);

		rendered = 0;
		expect(await exportClips([...sources.slice(0, 3), 90_000, ...sources.slice(3)])).toBe(201);
		// The new piece, and at most one neighbour whose picture id it happened to take.
		expect(rendered).toBeLessThanOrEqual(2);
	});

	it('separates hardware and software piece keys and clears only hardware pieces on runtime failure', async () => {
		const { store } = makeMemoryStore();
		const project = makeProject([makeVideo('v1', 0, 300)]);
		const baseSettings = {
			format: 'mp4' as const,
			codec: 'avc' as const,
			bitrate: 8_000_000,
			width: 1920,
			height: 1080,
			startFrame: 0,
			burnSubtitles: true
		};

		const hwPlan = await prepareExportPiecePlan({
			project,
			media: [],
			settings: {
				...baseSettings,
				hardwareEncode: true,
				composition: 'memory',
				encoderConfig: {
					codec: 'avc1.640028',
					width: 1920,
					height: 1080,
					bitrate: 8_000_000,
					bitrateMode: 'variable',
					latencyMode: 'quality'
				}
			},
			quality: 'standard',
			totalFrames: 300
		});
		const swPlan = await prepareExportPiecePlan({
			project,
			media: [],
			settings: {
				...baseSettings,
				hardwareEncode: false,
				composition: 'memory',
				encoderConfig: {
					codec: 'avc1.640028',
					width: 1920,
					height: 1080,
					bitrate: 8_000_000,
					bitrateMode: 'variable',
					latencyMode: 'quality'
				}
			},
			quality: 'standard',
			totalFrames: 300
		});
		expect(hwPlan.hashes.length).toBeGreaterThan(0);
		expect(hwPlan.hashes[0]).not.toBe(swPlan.hashes[0]);

		// Save one hardware video piece, one software video piece, and one audio mix.
		const hwSeg = makeEncodedSegment(0, 0, hwPlan.segments[0]!.frameCount);
		const swSeg = makeEncodedSegment(0, 0, swPlan.segments[0]!.frameCount);
		await store.writeVideoSegment({
			scope: 'local',
			projectId: project.id,
			hash: hwPlan.hashes[0]!,
			segment: hwSeg,
			firstFrame: 0,
			frameCount: hwPlan.segments[0]!.frameCount,
			fps: 30,
			raw: true,
			kind: 'encode',
			hardware: true
		});
		await store.writeVideoSegment({
			scope: 'local',
			projectId: project.id,
			hash: swPlan.hashes[0]!,
			segment: swSeg,
			firstFrame: 0,
			frameCount: swPlan.segments[0]!.frameCount,
			fps: 30,
			raw: true,
			kind: 'encode',
			hardware: false
		});
		await store.writeAudio('local', project.id, 'audio-hash-1', [
			{
				decoderConfig: {
					codec: 'mp4a.40.2',
					sampleRate: 48000,
					numberOfChannels: 2
				},
				packets: [{ data: new Uint8Array([1, 2, 3, 4]), timestamp: 0, duration: 0.02 }]
			}
		]);
		await store.flush();

		const removed = await store.clearHardwareVideoPieces('local', project.id);
		expect(removed).toBe(1);
		expect(await store.hasVideoSegment('local', project.id, hwPlan.hashes[0]!)).toBe(false);
		expect(await store.hasVideoSegment('local', project.id, swPlan.hashes[0]!)).toBe(true);
		expect(await store.hasAudio('local', project.id, 'audio-hash-1')).toBe(true);
	});

	it('keeps prepared piece boundaries intact under hardware workers with non-zero flush cost', async () => {
		const project = makeProject([makeVideo('v1', 0, 600)]);
		const prepared = [
			{ index: 0, firstFrame: 0, frameCount: 150, warmUpFrames: 0 },
			{ index: 1, firstFrame: 150, frameCount: 150, warmUpFrames: 3 },
			{ index: 2, firstFrame: 300, frameCount: 150, warmUpFrames: 3 },
			{ index: 3, firstFrame: 450, frameCount: 150, warmUpFrames: 3 }
		];
		const encodedRanges: Array<[number, number]> = [];
		const { encodeSegmentsInWorkers } = await import('../../media/render-segments');
		const openWorker: OpenSegmentWorker = (_job, onEvent) => {
			queueMicrotask(() => onEvent({ type: 'segment-ready' }));
			return {
				encode: (seg) => {
					encodedRanges.push([seg.firstFrame, seg.frameCount]);
					queueMicrotask(() =>
						onEvent({
							type: 'segment-encoded',
							segment: makeEncodedSegment(seg.index, seg.firstFrame, seg.frameCount)
						})
					);
				},
				terminate: () => {}
			};
		};

		const yielded: number[] = [];
		for await (const seg of encodeSegmentsInWorkers(
			{
				project,
				settings: {
					format: 'mp4',
					codec: 'avc',
					bitrate: 8_000_000,
					width: 1920,
					height: 1080,
					startFrame: 0,
					burnSubtitles: true,
					hardwareEncode: true
				},
				totalFrames: 600,
				planned: { segments: prepared, workCosts: [150, 153, 153, 153] },
				hardwareFlushCostFrames: 30,
				onProgress: () => {}
			},
			{ total: 2, encoding: 2, hwEncoding: 2 },
			openWorker
		)) {
			yielded.push(seg.index);
		}
		expect(yielded).toEqual([0, 1, 2, 3]);
		expect(encodedRanges.sort((a, b) => a[0] - b[0])).toEqual([
			[0, 150],
			[150, 150],
			[300, 150],
			[450, 150]
		]);
	});

	it('limits hardware render-ahead preparation to one hardware session', async () => {
		const { store } = makeMemoryStore();
		const { runRenderAheadPass } = await import('./pass');
		const { HardwareCodecStandin, SIMULATED_HARDWARE_MACHINES } =
			await import('../../media/__tests__/hardware-codec-standin');
		const { clearHardwareExportProbeCache } = await import('../../media/hardware-export-probe');
		const { resetDirectVideoEncoderCachesForTests } =
			await import('../../media/direct-video-encoder');

		const standin = new HardwareCodecStandin(SIMULATED_HARDWARE_MACHINES['nvidia-desktop'], 0.02);
		const restore = standin.install();
		clearHardwareExportProbeCache();
		resetDirectVideoEncoderCachesForTests();

		let openedHwWorkers = 0;
		const project = makeProject([makeVideo('v1', 0, 450)]);
		try {
			const result = await runRenderAheadPass({
				target: {
					project,
					media: [],
					format: 'mp4',
					codec: 'avc',
					quality: 'standard',
					width: 1920,
					height: 1080,
					range: { startFrame: 0, endFrame: 450 },
					subtitleMode: 'none'
				},
				mode: 'dialog',
				signal: new AbortController().signal,
				store,
				openVideoWorker: async () => (job, onEvent) => {
					if (job.settings.hardwareEncode) openedHwWorkers++;
					queueMicrotask(() => onEvent({ type: 'segment-ready' }));
					return {
						encode: (seg) => {
							queueMicrotask(() =>
								onEvent({
									type: 'segment-encoded',
									segment: makeEncodedSegment(seg.index, seg.firstFrame, seg.frameCount)
								})
							);
						},
						terminate: () => {}
					};
				}
			});
			expect(result.renderedVideoPieces).toBeGreaterThan(0);
			expect(openedHwWorkers).toBe(1);
		} finally {
			restore();
			clearHardwareExportProbeCache();
			resetDirectVideoEncoderCachesForTests();
		}
	});

	it('batch-checks video segment readiness across in-flight, manifest, cross-tab disk, and missing entries', async () => {
		const { root, store } = makeMemoryStore();
		const otherTab = makeMemoryStore({ root }).store;

		// Write h1 through store (manifest + disk), h2 through another tab (disk only), h3 deferred in RAM.
		await store.writeVideoSegment({
			scope: 'local',
			projectId: 'proj-batch',
			hash: 'h1',
			segment: makeEncodedSegment(0, 0, 60),
			firstFrame: 0,
			frameCount: 60,
			fps: 30,
			raw: true,
			kind: 'encode',
			encoderConfigKey: 'cfg-a'
		});
		await otherTab.writeVideoSegment({
			scope: 'local',
			projectId: 'proj-batch',
			hash: 'h2',
			segment: makeEncodedSegment(1, 60, 60),
			firstFrame: 60,
			frameCount: 60,
			fps: 30,
			raw: true,
			kind: 'encode',
			encoderConfigKey: 'cfg-a'
		});
		store.beginExportWriteBatch();
		const deferred = store.writeVideoSegment({
			scope: 'local',
			projectId: 'proj-batch',
			hash: 'h3',
			segment: makeEncodedSegment(2, 120, 60),
			firstFrame: 120,
			frameCount: 60,
			fps: 30,
			raw: true,
			kind: 'encode',
			encoderConfigKey: 'cfg-a'
		});
		try {
			const flags = await store.hasVideoSegments('local', 'proj-batch', [
				{ hash: 'h1', expectedEncoderConfigKey: 'cfg-a' },
				{ hash: 'h1', expectedEncoderConfigKey: 'cfg-wrong' },
				{ hash: 'h2', expectedEncoderConfigKey: 'cfg-a' },
				{ hash: 'h3', expectedEncoderConfigKey: 'cfg-a' },
				{ hash: 'h3', expectedEncoderConfigKey: 'cfg-wrong' },
				{ hash: 'h-missing', expectedEncoderConfigKey: 'cfg-a' }
			]);
			expect(flags).toEqual([true, false, true, true, false, false]);
		} finally {
			store.endExportWriteBatch(0);
			await deferred;
		}
	});
});
