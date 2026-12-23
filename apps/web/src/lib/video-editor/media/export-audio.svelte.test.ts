import { afterEach, expect, it } from 'vitest';
import {
	ALL_FORMATS,
	AudioSampleSink,
	BlobSource,
	BufferTarget,
	EncodedAudioPacketSource,
	EncodedPacketSink,
	Input,
	Mp4OutputFormat,
	Output,
	canEncodeAudio
} from 'mediabunny';
import { MIX_SAMPLE_RATE, mixAudioWindows } from '../audio/bounded-audio-mixer';
import { createFloat32WavBlob } from '../local-ai/audio';
import { AAC_FRAME_SAMPLES, AacLcEncoder, buildAacLcAudioSpecificConfig } from './aac-lc-encoder';
import { audioPacketRanges } from './audio-ranges';
import { encodeMixedAudio, writeAudioParts, type EncodedAudioPart } from './export-audio';
import type { MixEntry } from './mix-types';
import { mediaPool } from './pool.svelte';

const RATE = MIX_SAMPLE_RATE;
const SECONDS = 60;
const PACKET = AAC_FRAME_SAMPLES;
// A browser with its own AAC encoder writes one stream, so there are no segment joins to check.
const encodesAac = await canEncodeAudio('aac').catch(() => false);

/** A chord under a struck note every 0.35 s, so joins meet both held and sudden sound. */
function music(seconds = SECONDS): Float32Array {
	return Float32Array.from({ length: seconds * RATE }, (_, index) => {
		const time = index / RATE;
		const struck = time % 0.35;
		const tone = (hertz: number): number => Math.sin(2 * Math.PI * hertz * time);
		return (
			0.12 * (tone(220) + tone(277.2) + tone(329.6)) +
			0.4 * Math.exp(-struck * 25) * Math.sin(2 * Math.PI * 1800 * struck)
		);
	});
}

function entry(overrides: Partial<MixEntry> = {}): MixEntry {
	return {
		itemId: 'music',
		mediaId: 'music',
		whenSeconds: 0,
		sourceOffsetSeconds: 0,
		playbackRate: 1,
		pitchShiftSemitones: 0,
		audioEqStages: [],
		audioEffects: [],
		reversed: false,
		durationSeconds: SECONDS,
		gainPoints: [{ whenSeconds: 0, value: 1 }],
		previewGainPoints: [{ whenSeconds: 0, value: 1 }],
		mixerTrackGain: 1,
		transitionGainSpans: [],
		...overrides
	};
}

async function* each<T>(items: T[]): AsyncGenerator<T> {
	yield* items;
}

/** Store the parts as a file and decode it the way a player does. */
async function play(parts: EncodedAudioPart[]): Promise<Float32Array[]> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const destination = new EncodedAudioPacketSource('aac');
	output.addAudioTrack(destination);
	await output.start();
	await writeAudioParts(each(parts), destination);
	await output.finalize();
	const input = new Input({
		formats: ALL_FORMATS,
		source: new BlobSource(new Blob([target.buffer!]))
	});
	const left: number[] = [];
	const right: number[] = [];
	try {
		for await (const sample of new AudioSampleSink(
			(await input.getPrimaryAudioTrack())!
		).samples()) {
			const plane0 = new Float32Array(sample.numberOfFrames);
			const plane1 = new Float32Array(sample.numberOfFrames);
			sample.copyTo(plane0, { format: 'f32-planar', planeIndex: 0 });
			sample.copyTo(plane1, {
				format: 'f32-planar',
				planeIndex: Math.min(1, sample.numberOfChannels - 1)
			});
			for (const value of plane0) left.push(value);
			for (const value of plane1) right.push(value);
			sample.close();
		}
	} finally {
		input.dispose();
	}
	return [Float32Array.from(left), Float32Array.from(right)];
}

/** Build a synthetic stereo 48 kHz AAC-LC M4A blob with its raw source packets. */
async function makeAacM4a(seconds: number): Promise<{
	blob: Blob;
	sourcePackets: Uint8Array[];
}> {
	const left = music(seconds);
	const right = Float32Array.from({ length: seconds * RATE }, (_, i) => {
		const t = i / RATE;
		return 0.14 * Math.sin(2 * Math.PI * 261.6 * t) + 0.12 * Math.sin(2 * Math.PI * 392 * t);
	});
	const encoder = new AacLcEncoder({
		sampleRate: RATE,
		numberOfChannels: 2,
		bitrate: 192_000
	});
	const raw: Uint8Array<ArrayBuffer>[] = [];
	for (let off = 0; off + PACKET <= left.length; off += PACKET) {
		const pkt = encoder.encodeBlock([left, right], off);
		if (pkt) raw.push(pkt);
	}
	for (const pkt of encoder.flush()) raw.push(pkt);

	const decoderConfig: AudioDecoderConfig = {
		codec: 'mp4a.40.2',
		numberOfChannels: 2,
		sampleRate: RATE,
		description: buildAacLcAudioSpecificConfig(RATE, 2)
	};
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const destination = new EncodedAudioPacketSource('aac');
	output.addAudioTrack(destination);
	await output.start();
	await writeAudioParts(
		each([
			{
				decoderConfig,
				packets: raw.map((data, index) => ({
					data,
					timestamp: (index * PACKET) / RATE,
					duration: PACKET / RATE
				}))
			}
		]),
		destination
	);
	await output.finalize();
	const blob = new Blob([target.buffer!], { type: 'audio/mp4' });
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	const sourcePackets: Uint8Array[] = [];
	try {
		const track = (await input.getPrimaryAudioTrack())!;
		for await (const pkt of new EncodedPacketSink(track).packets()) {
			sourcePackets.push(pkt.data.slice());
		}
	} finally {
		input.dispose();
	}
	return { blob, sourcePackets };
}

/** Mix the timeline to float32 PCM so spliced AAC output can be checked sample-for-sample. */
async function mixReference(entries: MixEntry[], durationSeconds: number): Promise<Float32Array[]> {
	const total = Math.ceil(durationSeconds * RATE);
	const out = [new Float32Array(total), new Float32Array(total)];
	let cursor = 0;
	for await (const { samples } of mixAudioWindows(entries, durationSeconds)) {
		const take = Math.min(samples[0]!.length, total - cursor);
		out[0]!.set(samples[0]!.subarray(0, take), cursor);
		out[1]!.set(samples[1]!.subarray(0, take), cursor);
		cursor += take;
	}
	return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) return false;
	for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
	return true;
}

afterEach(() => mediaPool.clear());

it.skipIf(encodesAac)(
	'joins sound encoded in segments without a gap or an audible seam',
	async () => {
		const source = music();
		const blob = createFloat32WavBlob([source], RATE);
		const url = URL.createObjectURL(blob);
		mediaPool.upsert(
			{
				id: 'music',
				storageType: 'cloud',
				remoteUrl: url,
				fileName: 'music.wav',
				fileSize: blob.size,
				mimeType: blob.type,
				duration: SECONDS,
				width: 0,
				height: 0,
				fps: 30,
				codec: 'pcm-f32',
				bitrate: 1_536_000,
				audioCodec: 'pcm-f32',
				tags: []
			},
			'ready'
		);
		const parts = await Array.fromAsync(
			encodeMixedAudio({
				entries: [entry()],
				durationSeconds: SECONDS,
				codec: 'aac',
				bitrate: 192_000
			})
		);
		URL.revokeObjectURL(url);
		expect(parts).toHaveLength(3);
		const packets = parts.flatMap((part) => part.packets);
		expect(packets).toHaveLength(Math.ceil(source.length / PACKET) + 1);
		packets.forEach(({ timestamp }, index) =>
			expect(timestamp).toBeCloseTo((index * PACKET) / RATE, 6)
		);

		const [decoded] = await play(parts);
		// The encoder delays the sound by one packet.
		const errorIn = (packet: number): number => {
			let sum = 0;
			for (let index = packet * PACKET; index < (packet + 1) * PACKET; index++)
				sum += (decoded![index]! - source[index - PACKET]!) ** 2;
			return Math.sqrt(sum / PACKET);
		};
		const joins = [parts[0]!.packets.length, parts[0]!.packets.length + parts[1]!.packets.length];
		const seams: number[] = [];
		const elsewhere: number[] = [];
		for (let packet = 8; packet < packets.length - 8; packet++)
			(joins.some((join) => Math.abs(packet - join) <= 2) ? seams : elsewhere).push(
				errorIn(packet)
			);
		expect(seams).toHaveLength(10);
		expect(Math.max(...seams)).toBeLessThan(Math.max(...elsewhere));
	},
	60_000
);

it('splices unmodified AAC stretches for M4A fades and timer beeps without clicks', async () => {
	const dur = 12;
	const { blob, sourcePackets } = await makeAacM4a(dur);
	const url = URL.createObjectURL(blob);
	mediaPool.upsert(
		{
			id: 'aac-src',
			storageType: 'cloud',
			remoteUrl: url,
			fileName: 'music.m4a',
			fileSize: blob.size,
			mimeType: blob.type,
			duration: dur,
			width: 0,
			height: 0,
			fps: 30,
			codec: 'aac',
			bitrate: 192_000,
			audioCodec: 'aac',
			tags: ['audio']
		},
		'ready'
	);

	try {
		// Case (b): M4A with fade-in and fade-out at both ends
		const fadeEntries = [
			entry({
				itemId: 'm4a-fade',
				mediaId: 'aac-src',
				durationSeconds: dur,
				gainPoints: [
					{ whenSeconds: 0, value: 0 },
					{ whenSeconds: 1.5, value: 1 },
					{ whenSeconds: dur - 1.5, value: 1 },
					{ whenSeconds: dur, value: 0 }
				]
			})
		];
		// Case (c): AAC track plus short timer beeps in the middle
		const beepEntries = [
			entry({
				itemId: 'aac-base',
				mediaId: 'aac-src',
				durationSeconds: dur,
				gainPoints: [{ whenSeconds: 0, value: 1 }]
			}),
			entry({
				itemId: 'beep-1',
				mediaId: '',
				tone: { frequency: 880, seconds: 0.16, volume: 0.25 },
				whenSeconds: 4,
				durationSeconds: 0.16,
				gainPoints: [{ whenSeconds: 4, value: 1 }]
			}),
			entry({
				itemId: 'beep-2',
				mediaId: '',
				tone: { frequency: 1320, seconds: 0.16, volume: 0.25 },
				whenSeconds: 8,
				durationSeconds: 0.16,
				gainPoints: [{ whenSeconds: 8, value: 1 }]
			})
		];

		for (const entries of [fadeEntries, beepEntries]) {
			const parts = await Array.fromAsync(
				encodeMixedAudio({
					entries,
					durationSeconds: dur,
					codec: 'aac',
					bitrate: 192_000
				})
			);
			const packets = parts.flatMap((part) => part.packets);
			expect(packets).toHaveLength(Math.ceil((dur * RATE) / PACKET) + 1);

			// Identify which output packets were copied verbatim from sourcePackets
			// (source has firstPacketSample = 0, so output packet p copies source packet p - 1)
			const copiedFlags = packets.map(
				(pkt, p) =>
					p >= 1 && p - 1 < sourcePackets.length && bytesEqual(pkt.data, sourcePackets[p - 1]!)
			);
			const copiedCount = copiedFlags.filter(Boolean).length;
			expect(copiedCount).toBeGreaterThan(packets.length * 0.65);

			// Locate every splice transition (encoded <-> copied)
			const joins: number[] = [];
			for (let p = 1; p < copiedFlags.length; p++) {
				if (copiedFlags[p] !== copiedFlags[p - 1]) joins.push(p);
			}
			expect(joins.length).toBeGreaterThanOrEqual(2);

			// Verify decoded output numerically against mixed PCM: no click at any splice join
			const reference = await mixReference(entries, dur);
			const decoded = await play(parts);
			const maxErrIn = (packet: number): number => {
				let maxE = 0;
				for (let ch = 0; ch < 2; ch++) {
					const ref = reference[ch]!;
					const dec = decoded[ch]!;
					for (let i = 0; i < PACKET; i++) {
						const srcIdx = (packet - 1) * PACKET + i;
						const decIdx = packet * PACKET + i;
						if (srcIdx >= 0 && srcIdx < ref.length && decIdx < dec.length) {
							const err = Math.abs(dec[decIdx]! - ref[srcIdx]!);
							if (err > maxE) maxE = err;
						}
					}
				}
				return maxE;
			};

			let maxJoinErr = 0;
			let maxEncodedNormalErr = 0;
			for (let p = 4; p < packets.length - 4; p++) {
				const err = maxErrIn(p);
				const nearJoin = joins.some((j) => Math.abs(p - j) <= 1);
				if (nearJoin) {
					if (err > maxJoinErr) maxJoinErr = err;
				} else if (!copiedFlags[p]) {
					if (err > maxEncodedNormalErr) maxEncodedNormalErr = err;
				}
			}
			// Largest sample error at every splice join must not exceed the encoder's normal error
			expect(maxJoinErr).toBeLessThanOrEqual(Math.max(maxEncodedNormalErr * 1.15, 0.02));
		}
	} finally {
		URL.revokeObjectURL(url);
	}
}, 60_000);

it.skipIf(encodesAac)(
	'joins two separately encoded ranges as well as one pass does',
	async () => {
		const seconds = 120;
		const sound = music(seconds);
		// 44.1 kHz, so both ranges have to resample from the same phase.
		const source = Float32Array.from({ length: seconds * 44_100 }, (_, index) => {
			const at = (index * RATE) / 44_100;
			const before = Math.floor(at);
			return sound[before]! + (at - before) * ((sound[before + 1] ?? 0) - sound[before]!);
		});
		const blob = createFloat32WavBlob([source], 44_100);
		const url = URL.createObjectURL(blob);
		mediaPool.upsert(
			{
				id: 'music',
				storageType: 'cloud',
				remoteUrl: url,
				fileName: 'music.wav',
				fileSize: blob.size,
				mimeType: blob.type,
				duration: seconds,
				width: 0,
				height: 0,
				fps: 30,
				codec: 'pcm-f32',
				bitrate: 1_411_200,
				audioCodec: 'pcm-f32',
				tags: []
			},
			'ready'
		);
		try {
			const entries = [entry({ durationSeconds: seconds - 1, sourceOffsetSeconds: 0.01 })];
			const job = { entries, durationSeconds: seconds, codec: 'aac', bitrate: 192_000 } as const;
			const ranges = audioPacketRanges(entries, seconds, 2);
			expect(ranges).toHaveLength(2);
			const whole = await Array.fromAsync(encodeMixedAudio(job));
			const split: EncodedAudioPart[] = [];
			for (const range of ranges)
				split.push(...(await Array.fromAsync(encodeMixedAudio({ ...job, range }))));
			const times = (parts: EncodedAudioPart[]) =>
				parts.flatMap(({ packets }) => packets.map(({ timestamp }) => timestamp));
			expect(times(split)).toEqual(times(whole));

			const [mixed] = await mixReference(entries, seconds);
			// The encoder delays the sound by one packet.
			const errorsOf = async (parts: EncodedAudioPart[]): Promise<number[]> => {
				const [decoded] = await play(parts);
				return times(parts).map((_, packet) => {
					let sum = 0;
					for (let index = packet * PACKET; index < (packet + 1) * PACKET; index++)
						sum += (decoded![index]! - (mixed![index - PACKET] ?? 0)) ** 2;
					return Math.sqrt(sum / PACKET);
				});
			};
			const onePass = (await errorsOf(whole)).slice(8, -60);
			const joined = (await errorsOf(split)).slice(8, -60);
			const border = ranges[1]!.firstPacket - 8;
			const most = Math.max(...onePass);
			expect(most).toBeLessThan(0.02);
			expect(Math.max(...joined.slice(border - 4, border + 8))).toBeLessThanOrEqual(most);
			expect(Math.max(...joined)).toBeLessThanOrEqual(most * 1.05);
		} finally {
			URL.revokeObjectURL(url);
		}
	},
	120_000
);
