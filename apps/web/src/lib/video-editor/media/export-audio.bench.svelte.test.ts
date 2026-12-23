import { afterEach, describe, expect, it } from 'vitest';
import {
	ALL_FORMATS,
	AudioSample,
	AudioSampleSource,
	BlobSource,
	BufferTarget,
	EncodedAudioPacketSource,
	EncodedPacketSink,
	EncodedVideoPacketSource,
	Input,
	Mp3OutputFormat,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSource,
	type EncodedPacket,
	type InputAudioTrack,
	type InputVideoTrack
} from 'mediabunny';
import { setWorkspaceRoot } from '@openpost/editor-shared/workspace';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import mp3Url from '../../../../../../tests/app/fixtures/product-demos/lisbon-beat.mp3?url';
import { ensureAudioEncoder } from './audio-encoders';
import { mediaPool } from './pool.svelte';
import { renderAudioExport } from './render-execution';

// Opt-in: VITE_OPENPOST_VIDEO_BENCH=1 bunx vitest run --project client <this file>
const enabled = import.meta.env.VITE_OPENPOST_VIDEO_BENCH === '1';
const SECONDS = 23 * 60;
const FPS = 30;
const RATE = 48_000;
const SHORT_SECONDS = 10;

async function shortRecording(): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const video = new VideoSampleSource({ codec: 'avc', bitrate: 200_000, keyFrameInterval: 2 });
	const audio = new AudioSampleSource({ codec: 'aac', bitrate: 192_000 });
	output.addVideoTrack(video, { frameRate: FPS });
	output.addAudioTrack(audio);
	await output.start();
	const canvas = new OffscreenCanvas(320, 180);
	const context = canvas.getContext('2d')!;
	for (let frame = 0; frame < SHORT_SECONDS * FPS; frame++) {
		context.fillStyle = `hsl(${frame} 50% 50%)`;
		context.fillRect(0, 0, 320, 180);
		const sample = new VideoSample(canvas, { timestamp: frame / FPS, duration: 1 / FPS });
		await video.add(sample);
		sample.close();
	}
	video.close();
	const data = new Float32Array(SHORT_SECONDS * RATE * 2);
	for (let index = 0; index < SHORT_SECONDS * RATE; index++) {
		const value = Math.sin((2 * Math.PI * 220 * index) / RATE) * 0.3 + (Math.random() - 0.5) * 0.05;
		data[index * 2] = value;
		data[index * 2 + 1] = value * 0.8;
	}
	const sample = new AudioSample({
		data,
		format: 'f32',
		numberOfChannels: 2,
		sampleRate: RATE,
		timestamp: 0
	});
	await audio.add(sample);
	sample.close();
	audio.close();
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

async function packetsOf(sink: EncodedPacketSink): Promise<EncodedPacket[]> {
	const packets: EncodedPacket[] = [];
	for await (const packet of sink.packets()) packets.push(packet);
	return packets;
}

type AddPacket = (packet: EncodedPacket, first: boolean) => Promise<void>;

/** Adds a copy of the track to the output. The result repeats its packets for the whole timeline. */
async function repeatTrack(
	track: InputAudioTrack | InputVideoTrack,
	output: Output
): Promise<() => Promise<void>> {
	const packets = await packetsOf(new EncodedPacketSink(track));
	let add: AddPacket;
	let close: () => void;
	if (track.isAudioTrack()) {
		const source = new EncodedAudioPacketSource((await track.getCodec())!);
		const decoderConfig = (await track.getDecoderConfig())!;
		output.addAudioTrack(source);
		add = (packet, first) => source.add(packet, first ? { decoderConfig } : undefined);
		close = () => source.close();
	} else if (track.isVideoTrack()) {
		const source = new EncodedVideoPacketSource((await track.getCodec())!);
		const decoderConfig = (await track.getDecoderConfig())!;
		output.addVideoTrack(source, { frameRate: FPS });
		add = (packet, first) => source.add(packet, first ? { decoderConfig } : undefined);
		close = () => source.close();
	}
	return async () => {
		let sequence = 0;
		for (let time = 0; time < SECONDS;)
			for (const packet of packets) {
				await add(packet.clone({ timestamp: time, sequenceNumber: sequence }), sequence === 0);
				time += packet.duration;
				sequence++;
			}
		close();
	};
}

/** Repeats a short file's packets until it lasts as long as the benchmark timeline. */
async function lengthen(blob: Blob, format: 'mp3' | 'mp4', withVideo: boolean): Promise<Blob> {
	const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
	const target = new BufferTarget();
	const output = new Output({
		format: format === 'mp3' ? new Mp3OutputFormat() : new Mp4OutputFormat(),
		target
	});
	const writers = [await repeatTrack((await input.getPrimaryAudioTrack())!, output)];
	if (withVideo) writers.push(await repeatTrack((await input.getPrimaryVideoTrack())!, output));
	await output.start();
	await Promise.all(writers.map((write) => write()));
	await output.finalize();
	input.dispose();
	return new Blob([target.buffer!], { type: format === 'mp3' ? 'audio/mpeg' : 'video/mp4' });
}

function register(id: string, blob: Blob, audioCodec: string): void {
	mediaPool.upsert(
		{
			id,
			storageType: 'cloud',
			remoteUrl: URL.createObjectURL(blob),
			fileName: id,
			fileSize: blob.size,
			mimeType: blob.type,
			duration: SECONDS,
			width: 320,
			height: 180,
			fps: FPS,
			codec: 'avc',
			bitrate: 200_000,
			audioCodec,
			tags: []
		},
		'ready'
	);
}

const track = (id: string, order: number, muted = false): TimelineTrack => ({
	id,
	name: id,
	order,
	kind: 'audio',
	height: 80,
	visible: true,
	locked: false,
	muted,
	solo: false
});

const clip = (mediaId: string, trackId: string, extra: Partial<TimelineItem>): TimelineItem => ({
	id: mediaId,
	type: 'audio',
	trackId,
	mediaId,
	from: 0,
	durationInFrames: SECONDS * FPS,
	label: mediaId,
	sourceFps: FPS,
	...extra
});

export function project(music: 'mp3' | 'm4a', voiceMuted: boolean): Project {
	return {
		id: 'bench-audio',
		name: 'Bench audio',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: SECONDS,
		metadata: { width: 320, height: 180, fps: FPS },
		timeline: {
			tracks: [track('voice', 0, voiceMuted), track('music', 1)],
			items: [
				clip('recording', 'voice', {}),
				clip(music, 'music', { volume: 0.3, audioFadeIn: 2, audioFadeOut: 3 })
			]
		}
	};
}

export async function sources(): Promise<void> {
	const recording = await shortRecording();
	register('recording', await lengthen(recording, 'mp4', true), 'aac');
	register('m4a', await lengthen(recording, 'mp4', false), 'aac');
	register('mp3', await lengthen(await (await fetch(mp3Url)).blob(), 'mp3', false), 'mp3');
}

afterEach(() => mediaPool.clear());

describe.skipIf(!enabled)('export sound benchmark (23 min)', () => {
	it('measures sound exports', { timeout: 900_000 }, async () => {
		setWorkspaceRoot(await navigator.storage.getDirectory());
		await ensureAudioEncoder('aac');
		await sources();
		for (const [music, voiceMuted] of [
			['mp3', true],
			['m4a', true],
			['mp3', false],
			['m4a', false]
		] as const) {
			const timeline = project(music, voiceMuted);
			const name = `${music} music, recording ${voiceMuted ? 'muted' : 'audible'}`;
			let blocked = 0;
			let longest = 0;
			const observer = new PerformanceObserver((list) => {
				for (const { duration } of list.getEntries()) {
					blocked += duration;
					longest = Math.max(longest, duration);
				}
			});
			observer.observe({ type: 'longtask' });
			const start = performance.now();
			const result = await renderAudioExport(timeline, { format: 'aac' });
			const seconds = (performance.now() - start) / 1000;
			observer.disconnect();
			console.log(
				`[bench] ${name}: mix+encode ${seconds.toFixed(1)} s, ` +
					`page blocked ${blocked.toFixed(0)} ms, longest ${longest.toFixed(0)} ms, ` +
					`${(result.blob.size / 1e6).toFixed(1)} MB`
			);
			expect(result.threadFallbackReason).toBeUndefined();
			expect(result.blob.size).toBeGreaterThan(20_000_000);
		}
	});
});
