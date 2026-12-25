/**
 * Property test: applies a seeded sequence of random edits (trim, move, insert before, delete,
 * effect, caption text, transition, speed, undo) and verifies that exporting with the OPFS piece
 * store matches exporting without it, picture for picture and frame for frame.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	ALL_FORMATS,
	AudioSampleSink,
	BlobSource,
	BufferTarget,
	Input,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSink,
	VideoSampleSource
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { setWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { createFloat32WavBlob } from '../../local-ai/audio';
import { mediaPool } from '../../media/pool.svelte';
import { planarByteLength, VIDEO_COLOR_SPACE } from '../../media/planar-picture';
import { renderVideoExport } from '../../media/render-execution';
import type { Project, TimelineItem, TimelineTransition } from '../../project/types';
import { renderAheadStore } from './piece-store';
import { RENDER_AHEAD_OPFS_ROOT } from './version';

const FPS = 30;
const RATE = 48_000;
const SIZE = 128;
const SRC_FRAMES = FPS * 6; // 6 s synthetic source, 1 s keyframes -> fast and tiny

function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function clone<T>(value: T): T {
	// SAFETY: test fixtures are plain JSON-serializable project documents.
	return JSON.parse(JSON.stringify(value)) as T;
}

/** Distinct visual per source frame (colour gradient + frame-coded bars) so any mismatch stands out. */
async function makeSyntheticSource(hueOffset: number): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const source = new VideoSampleSource({ codec: 'avc', bitrate: 1_500_000, keyFrameInterval: 1 });
	output.addVideoTrack(source, { frameRate: FPS });
	await output.start();
	const canvas = new OffscreenCanvas(SIZE, SIZE);
	const ctx = canvas.getContext('2d')!;
	for (let frame = 0; frame < SRC_FRAMES; frame++) {
		const hue = (hueOffset + frame * 2) % 360;
		ctx.fillStyle = `hsl(${hue}, 60%, 35%)`;
		ctx.fillRect(0, 0, SIZE, SIZE);
		// Binary frame barcode along the top row.
		ctx.fillStyle = '#ffffff';
		for (let bit = 0; bit < 9; bit++) {
			if (frame & (1 << bit)) ctx.fillRect(bit * 14, 4, 12, 16);
		}
		// Moving marker bar across the middle.
		ctx.fillStyle = '#ffd166';
		ctx.fillRect((frame * 5) % (SIZE - 16), 44, 16, 20);

		const rgba = ctx.getImageData(0, 0, SIZE, SIZE).data;
		const planes = new Uint8Array(planarByteLength(SIZE, SIZE)).fill(128);
		// Convert RGB -> limited-range BT.709 I420.
		for (let y = 0; y < SIZE; y++) {
			for (let x = 0; x < SIZE; x++) {
				const idx = (y * SIZE + x) * 4;
				const r = rgba[idx]!;
				const g = rgba[idx + 1]!;
				const b = rgba[idx + 2]!;
				planes[y * SIZE + x] = Math.round(16 + (0.1826 * r + 0.6142 * g + 0.062 * b));
			}
		}
		const uOff = SIZE * SIZE;
		const vOff = uOff + (SIZE * SIZE) / 4;
		for (let y = 0; y < SIZE; y += 2) {
			for (let x = 0; x < SIZE; x += 2) {
				const idx = (y * SIZE + x) * 4;
				const r = rgba[idx]!;
				const g = rgba[idx + 1]!;
				const b = rgba[idx + 2]!;
				const cIdx = (y >> 1) * (SIZE >> 1) + (x >> 1);
				planes[uOff + cIdx] = Math.round(128 + (-0.1006 * r - 0.3386 * g + 0.4392 * b));
				planes[vOff + cIdx] = Math.round(128 + (0.4392 * r - 0.3989 * g - 0.0403 * b));
			}
		}
		const vf = new VideoFrame(planes, {
			format: 'I420',
			codedWidth: SIZE,
			codedHeight: SIZE,
			timestamp: 0,
			colorSpace: VIDEO_COLOR_SPACE
		});
		const sample = new VideoSample(vf, { timestamp: frame / FPS, duration: 1 / FPS });
		await source.add(sample);
		sample.close();
	}
	source.close();
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

function makeToneWav(seconds: number, hz = 440): Blob {
	const total = Math.round(RATE * seconds);
	const samples = new Float32Array(total);
	for (let i = 0; i < total; i++) {
		samples[i] = 0.25 * Math.sin((2 * Math.PI * hz * i) / RATE);
	}
	return createFloat32WavBlob([samples], RATE);
}

interface DecodedOutput {
	frames: Array<{ timestamp: number; rgba: Uint8ClampedArray }>;
	audioSamples: number;
	audioRms: number;
}

async function decodeVideoAndAudio(blob: Blob): Promise<DecodedOutput> {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	const canvas = new OffscreenCanvas(SIZE, SIZE);
	const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
	const frames: DecodedOutput['frames'] = [];
	let audioSamples = 0;
	let audioSumSq = 0;
	try {
		const vTrack = await input.getPrimaryVideoTrack();
		if (vTrack) {
			for await (const sample of new VideoSampleSink(vTrack).samples()) {
				sample.draw(ctx, 0, 0);
				frames.push({
					timestamp: sample.timestamp,
					rgba: new Uint8ClampedArray(ctx.getImageData(0, 0, SIZE, SIZE).data)
				});
				sample.close();
			}
		}
		const aTrack = await input.getPrimaryAudioTrack();
		if (aTrack) {
			for await (const sample of new AudioSampleSink(aTrack).samples()) {
				const buf = new Float32Array(sample.numberOfFrames);
				sample.copyTo(buf, { planeIndex: 0, format: 'f32-planar' });
				for (let i = 0; i < buf.length; i++) audioSumSq += buf[i]! * buf[i]!;
				audioSamples += buf.length;
				sample.close();
			}
		}
	} finally {
		input.dispose();
	}
	return {
		frames,
		audioSamples,
		audioRms: audioSamples > 0 ? Math.sqrt(audioSumSq / audioSamples) : 0
	};
}

function framePsnrDb(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
	let sse = 0;
	let count = 0;
	for (let i = 0; i < a.length; i += 4) {
		const dr = a[i]! - b[i]!;
		const dg = a[i + 1]! - b[i + 1]!;
		const db = a[i + 2]! - b[i + 2]!;
		sse += dr * dr + dg * dg + db * db;
		count += 3;
	}
	if (sse === 0) return 100;
	return Math.min(100, 10 * Math.log10((255 * 255 * count) / sse));
}

function normalizeDuration(project: Project): Project {
	const maxEnd = (project.timeline?.items ?? []).reduce(
		(max, item) => Math.max(max, item.from + item.durationInFrames),
		0
	);
	project.duration = maxEnd / FPS;
	return project;
}

describe('render-ahead property equivalence', () => {
	let root: FileSystemDirectoryHandle;

	beforeEach(async () => {
		root = await navigator.storage.getDirectory();
		setWorkspaceRoot(root);
		mediaPool.clear();
		await renderAheadStore.clearAll();
		await root.removeEntry('projects', { recursive: true }).catch(() => undefined);
	});

	afterEach(async () => {
		mediaPool.clear();
		await renderAheadStore.clearAll();
		await root.removeEntry('projects', { recursive: true }).catch(() => undefined);
	});

	async function loadFixtures() {
		const [vidA, vidB] = await Promise.all([makeSyntheticSource(10), makeSyntheticSource(180)]);
		const wav = makeToneWav(10, 440);
		const mediaDir = await (
			await (
				await root.getDirectoryHandle('projects', { create: true })
			).getDirectoryHandle('prop-proj', { create: true })
		).getDirectoryHandle('media', { create: true });

		const writeMedia = async (name: string, blob: Blob) => {
			const h = await mediaDir.getFileHandle(name, { create: true });
			const w = await h.createWritable();
			await w.write(blob);
			await w.close();
			return h;
		};
		const [hA, hB, hAudio] = await Promise.all([
			writeMedia('a.mp4', vidA),
			writeMedia('b.mp4', vidB),
			writeMedia('music.wav', wav)
		]);
		const keyframes = Array.from({ length: SRC_FRAMES / FPS }, (_, i) => i);
		const addMeta = (
			id: string,
			name: string,
			blob: Blob,
			handle: FileSystemFileHandle,
			isAudio = false
		): MediaMetadata => ({
			id,
			storageType: 'handle',
			fileHandle: handle,
			fileName: name,
			fileSize: blob.size,
			fileLastModified: 1_700_000_000_000,
			mimeType: isAudio ? 'audio/wav' : 'video/mp4',
			duration: isAudio ? 10 : SRC_FRAMES / FPS,
			width: isAudio ? 0 : SIZE,
			height: isAudio ? 0 : SIZE,
			fps: isAudio ? 0 : FPS,
			codec: isAudio ? '' : 'avc',
			bitrate: isAudio ? 768_000 : 1_500_000,
			audioCodec: isAudio ? 'pcm-s16' : undefined,
			hasAudio: isAudio,
			keyframeTimestamps: isAudio ? undefined : keyframes,
			tags: [isAudio ? 'audio' : 'video']
		});
		mediaPool.upsert(addMeta('vid-a', 'a.mp4', vidA, hA), 'ready');
		mediaPool.upsert(addMeta('vid-b', 'b.mp4', vidB, hB), 'ready');
		mediaPool.upsert(addMeta('music', 'music.wav', wav, hAudio, true), 'ready');
	}

	function initialProject(): Project {
		const track = {
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false
		};
		const items: TimelineItem[] = [
			{
				id: 'clip-1',
				trackId: 'v1',
				type: 'video',
				mediaId: 'vid-a',
				from: 0,
				durationInFrames: 60,
				label: 'Clip 1',
				sourceStart: 0,
				sourceEnd: 60,
				sourceDuration: SRC_FRAMES,
				sourceFps: FPS,
				sourceWidth: SIZE,
				sourceHeight: SIZE
			},
			{
				id: 'clip-2',
				trackId: 'v1',
				type: 'video',
				mediaId: 'vid-b',
				from: 60,
				durationInFrames: 60,
				label: 'Clip 2',
				sourceStart: 30,
				sourceEnd: 90,
				sourceDuration: SRC_FRAMES,
				sourceFps: FPS,
				sourceWidth: SIZE,
				sourceHeight: SIZE
			},
			{
				id: 'clip-3',
				trackId: 'v1',
				type: 'video',
				mediaId: 'vid-a',
				from: 120,
				durationInFrames: 60,
				label: 'Clip 3',
				sourceStart: 60,
				sourceEnd: 120,
				sourceDuration: SRC_FRAMES,
				sourceFps: FPS,
				sourceWidth: SIZE,
				sourceHeight: SIZE
			},
			{
				id: 'cap-1',
				trackId: 'v2',
				type: 'text',
				from: 5,
				durationInFrames: 45,
				label: 'Caption',
				text: 'Initial',
				fontSize: 20,
				color: '#ffffff',
				transform: { x: 0, y: 36, width: 110, height: 30, opacity: 1 }
			},
			{
				id: 'bgm',
				trackId: 'a1',
				type: 'audio',
				mediaId: 'music',
				from: 0,
				durationInFrames: 180,
				label: 'Music',
				sourceStart: 0,
				sourceFps: FPS,
				volume: 0.4
			}
		];
		return normalizeDuration({
			id: 'prop-proj',
			name: 'Property',
			description: '',
			createdAt: 0,
			updatedAt: 0,
			duration: 6,
			metadata: { width: SIZE, height: SIZE, fps: FPS },
			timeline: {
				tracks: [
					{ ...track, id: 'v2', name: 'V2', kind: 'video', order: 0 },
					{ ...track, id: 'v1', name: 'V1', kind: 'video', order: 1 },
					{ ...track, id: 'a1', name: 'A1', kind: 'audio', order: 2 }
				],
				items,
				transitions: []
			}
		});
	}

	async function assertExportEquivalence(project: Project, label: string) {
		const cached = await renderVideoExport(project, {
			format: 'mp4',
			codec: 'avc',
			quality: 'standard',
			usePieceStore: true
		});
		const reference = await renderVideoExport(project, {
			format: 'mp4',
			codec: 'avc',
			quality: 'standard',
			usePieceStore: false
		});
		const [decA, decB] = await Promise.all([
			decodeVideoAndAudio(cached.blob),
			decodeVideoAndAudio(reference.blob)
		]);
		expect(decA.frames.length, `${label}: frame count`).toBe(decB.frames.length);
		expect(decA.frames.length, `${label}: non-empty`).toBeGreaterThan(0);
		let minPsnr = 100;
		for (let i = 0; i < decA.frames.length; i++) {
			expect(decA.frames[i]!.timestamp, `${label}: timestamp frame ${i}`).toBeCloseTo(
				decB.frames[i]!.timestamp,
				3
			);
			const psnr = framePsnrDb(decA.frames[i]!.rgba, decB.frames[i]!.rgba);
			if (psnr < minPsnr) minPsnr = psnr;
		}
		expect(minPsnr, `${label}: min per-frame PSNR`).toBeGreaterThanOrEqual(34);
		expect(
			Math.abs(decA.audioSamples - decB.audioSamples),
			`${label}: audio length`
		).toBeLessThanOrEqual(2048);
		expect(decA.audioRms, `${label}: audio RMS`).toBeCloseTo(decB.audioRms, 1);
		return cached;
	}

	it('matches reference export frame-for-frame across random edits (trim, move, insert before, delete, effect, caption, transition, speed, undo) and corruption', async () => {
		await loadFixtures();
		const rng = mulberry32(0x1234abcd);
		let current = initialProject();
		const history: Project[] = [];
		const pushHistory = () => history.push(clone(current));

		// Initial baseline export populates the piece store.
		await assertExportEquivalence(current, 'baseline');

		// 1. Caption text edit (only the caption's piece re-renders).
		pushHistory();
		const cap = current.timeline!.items.find((i) => i.id === 'cap-1')!;
		cap.text = `Edited ${Math.floor(rng() * 100)}`;
		const afterCaption = await assertExportEquivalence(current, 'caption-text');
		expect(afterCaption.cachedSeconds ?? 0).toBeGreaterThan(0);

		// 2. Insert before (prepends a new clip shifting all later clips; shifted tail hits store!).
		pushHistory();
		const shift = 45;
		for (const item of current.timeline!.items) {
			if (item.type !== 'audio') item.from += shift;
		}
		current.timeline!.items.unshift({
			id: 'clip-intro',
			trackId: 'v1',
			type: 'video',
			mediaId: 'vid-b',
			from: 0,
			durationInFrames: shift,
			label: 'Intro',
			sourceStart: 0,
			sourceEnd: shift,
			sourceDuration: SRC_FRAMES,
			sourceFps: FPS,
			sourceWidth: SIZE,
			sourceHeight: SIZE
		});
		current.timeline!.items.find((i) => i.id === 'bgm')!.durationInFrames += shift;
		normalizeDuration(current);
		const afterInsert = await assertExportEquivalence(current, 'insert-before');
		expect(afterInsert.cachedSeconds ?? 0).toBeGreaterThan(0);

		// 3. Trim (shortens clip-2).
		pushHistory();
		const clip2 = current.timeline!.items.find((i) => i.id === 'clip-2')!;
		clip2.sourceStart = (clip2.sourceStart ?? 0) + 15;
		clip2.durationInFrames -= 15;
		normalizeDuration(current);
		await assertExportEquivalence(current, 'trim');

		// 4. Move (shifts caption to a later clip).
		pushHistory();
		const movedCap = current.timeline!.items.find((i) => i.id === 'cap-1')!;
		movedCap.from = 130;
		await assertExportEquivalence(current, 'move');

		// 5. Effect (adds planar Gaussian blur on one clip, modifying pixels without needing WebGL2 in headless test workers).
		pushHistory();
		const clip1 = current.timeline!.items.find((i) => i.id === 'clip-1')!;
		clip1.effects = [
			{
				id: 'fx-blur',
				type: 'gpu',
				effectId: 'gpu-gaussian-blur',
				enabled: true,
				params: { radius: 8, samples: 12 }
			}
		];
		await assertExportEquivalence(current, 'effect');

		// 6. Transition (crossfade between intro and clip-1).
		pushHistory();
		const tr: TimelineTransition = {
			id: 'tr-1',
			type: 'crossfade',
			presentation: 'fade',
			durationInFrames: 18,
			fromItemId: 'clip-intro',
			toItemId: 'clip-1'
		};
		current.timeline!.transitions = [tr];
		await assertExportEquivalence(current, 'transition');

		// 7. Speed change on clip-3.
		pushHistory();
		const clip3 = current.timeline!.items.find((i) => i.id === 'clip-3')!;
		clip3.speed = 1.5;
		clip3.durationInFrames = 40;
		normalizeDuration(current);
		await assertExportEquivalence(current, 'speed');

		// 8. Delete clip-2.
		pushHistory();
		current.timeline!.items = current.timeline!.items.filter((i) => i.id !== 'clip-2');
		normalizeDuration(current);
		await assertExportEquivalence(current, 'delete');

		// 9. Undo back to the caption-edited snapshot -> 100% cache hit from piece store!
		current = history[1]!;
		const afterUndo = await assertExportEquivalence(current, 'undo');
		expect(afterUndo.cachedSeconds ?? 0).toBeCloseTo(current.duration, 1);

		// 10. Corrupt one stored OPFS piece file -> export recovers cleanly and matches reference!
		const storeRoot = await root.getDirectoryHandle(RENDER_AHEAD_OPFS_ROOT);
		const localDir = await storeRoot.getDirectoryHandle('local');
		const projDir = await localDir.getDirectoryHandle('prop-proj');
		// SAFETY: Chromium OPFS directory handles implement the async iterable `entries()` method.
		const iter = (
			projDir as FileSystemDirectoryHandle & {
				entries: () => AsyncIterableIterator<[string, FileSystemHandle]>;
			}
		).entries();
		for await (const [name, handle] of iter) {
			if (name.endsWith('.seg') && handle.kind === 'file') {
				// SAFETY: `handle.kind === 'file'` narrows FileSystemHandle to FileSystemFileHandle.
				const w = await (handle as FileSystemFileHandle).createWritable();
				await w.write(new Uint8Array([0, 1, 2, 3, 4, 5]));
				await w.close();
				break;
			}
		}
		await assertExportEquivalence(current, 'corrupt-piece-recovery');
	}, 240_000);
});
