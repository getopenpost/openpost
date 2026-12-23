import { describe, expect, it } from 'vitest';
import {
	AAC_FRAME_SAMPLES,
	AacLcEncoder,
	SHAPE_KBD,
	SHAPE_SINE,
	WINDOW_EIGHT_SHORT,
	WINDOW_LONG_START,
	WINDOW_ONLY_LONG,
	buildAacLcAudioSpecificConfig
} from './aac-lc-encoder';
import {
	isSpliceableAacLcConfig,
	parseAacFrameWindow,
	planAudioSplice,
	refineSpliceBoundaries,
	sliceEntriesForWindow,
	sourceKey,
	type SpliceableSourceInfo
} from './audio-packet-splice';
import type { MixEntry } from './mix-types';

const RATE = 48_000;

function baseEntry(overrides: Partial<MixEntry> = {}): MixEntry {
	return {
		itemId: 'clip-1',
		mediaId: 'src-1',
		whenSeconds: 0,
		sourceOffsetSeconds: 0,
		playbackRate: 1,
		pitchShiftSemitones: 0,
		audioEqStages: [],
		audioEffects: [],
		reversed: false,
		durationSeconds: 60,
		gainPoints: [{ whenSeconds: 0, value: 1 }],
		previewGainPoints: [{ whenSeconds: 0, value: 1 }],
		mixerTrackGain: 1,
		transitionGainSpans: [],
		...overrides
	};
}

function makeSource(
	mediaId: string,
	durationSeconds: number,
	firstPacketSample = -AAC_FRAME_SAMPLES
): SpliceableSourceInfo {
	const packetCount = Math.ceil((durationSeconds * RATE) / AAC_FRAME_SAMPLES) + 1;
	return {
		mediaId,
		firstPacketSample,
		endPacketSample: firstPacketSample + packetCount * AAC_FRAME_SAMPLES,
		packetCount
	};
}

describe('isSpliceableAacLcConfig', () => {
	it('accepts standard 2-byte and FFmpeg 5-byte stereo 48 kHz AAC-LC configs', () => {
		const asc = buildAacLcAudioSpecificConfig(48_000, 2);
		expect(Array.from(asc)).toEqual([0x11, 0x90]);
		expect(
			isSpliceableAacLcConfig({
				codec: 'mp4a.40.2',
				sampleRate: 48_000,
				numberOfChannels: 2,
				description: asc
			})
		).toBe(true);
		// FFmpeg explicit SBR-absent signaling (0x2b7, extAot=5, sbrPresent=0)
		expect(
			isSpliceableAacLcConfig({
				codec: 'mp4a.40.2',
				sampleRate: 48_000,
				numberOfChannels: 2,
				description: new Uint8Array([0x11, 0x90, 0x56, 0xe5, 0x00])
			})
		).toBe(true);
	});

	it('rejects SBR, wrong sample rate, mono, and 960-sample AAC', () => {
		// sbrPresentFlag = 1
		expect(
			isSpliceableAacLcConfig({
				codec: 'mp4a.40.2',
				sampleRate: 48_000,
				numberOfChannels: 2,
				description: new Uint8Array([0x11, 0x90, 0x56, 0xe5, 0x80])
			})
		).toBe(false);
		expect(
			isSpliceableAacLcConfig({
				codec: 'mp4a.40.2',
				sampleRate: 44_100,
				numberOfChannels: 2,
				description: buildAacLcAudioSpecificConfig(44_100, 2)
			})
		).toBe(false);
		expect(
			isSpliceableAacLcConfig({
				codec: 'mp4a.40.2',
				sampleRate: 48_000,
				numberOfChannels: 1,
				description: buildAacLcAudioSpecificConfig(48_000, 1)
			})
		).toBe(false);
		// frameLengthFlag = 1 (960 samples)
		expect(
			isSpliceableAacLcConfig({
				codec: 'mp4a.40.2',
				sampleRate: 48_000,
				numberOfChannels: 2,
				description: new Uint8Array([0x11, 0x94])
			})
		).toBe(false);
	});
});

describe('parseAacFrameWindow', () => {
	it('parses window_sequence and window_shape from emitted stereo packets and skips ID_FIL', () => {
		const enc = new AacLcEncoder({ sampleRate: RATE, numberOfChannels: 2, bitrate: 192_000 });
		const block = [new Float32Array(AAC_FRAME_SAMPLES), new Float32Array(AAC_FRAME_SAMPLES)];
		for (let i = 0; i < AAC_FRAME_SAMPLES; i++) {
			block[0]![i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / RATE);
			block[1]![i] = 0.25 * Math.sin((2 * Math.PI * 660 * i) / RATE);
		}
		enc.encodeBlock(block, 0, { forceLong: true, windowShape: SHAPE_SINE });
		const pktSine = enc.encodeBlock(block, 0, { forceLong: true, windowShape: SHAPE_KBD })!;
		const pktKbd = enc.encodeBlock(block, 0, { forceLong: true, windowShape: SHAPE_SINE })!;

		expect(parseAacFrameWindow(pktSine)).toEqual({
			windowSequence: WINDOW_ONLY_LONG,
			windowShape: SHAPE_SINE
		});
		expect(parseAacFrameWindow(pktKbd)).toEqual({
			windowSequence: WINDOW_ONLY_LONG,
			windowShape: SHAPE_KBD
		});

		// Prepend a 3-byte ID_FIL element (id=6=110, count=3=0011 -> 0b1100011 + 24 fill bits)
		// Construct by bit-shifting pktKbd after 3+4+24 = 31 bits? Simpler: count=1 -> 3+4+8 = 15 bits + 1 bit from pkt
		// Use count=2 -> 3+4+16 = 23 bits; easiest: 3+4+25? No, ID_FIL with count=1: 3 + 4 + 8 = 15 bits.
		// Construct exact bitstream: id=6 (3b), count=1 (4b), payload=0xaa (8b), then ID_CPE(001), tag(0000), cw(1), res(0), seq(00), shape(1)
		// Bits: 110 0001 10101010 001 0000 1 0 00 1 0000
		const withFil = new Uint8Array([0b11000011, 0b01010100, 0b01000010, 0b00100000]);
		expect(parseAacFrameWindow(withFil)).toEqual({
			windowSequence: WINDOW_ONLY_LONG,
			windowShape: SHAPE_KBD
		});
	});
});

describe('planAudioSplice', () => {
	it('copies the unity middle of an M4A track with fades at both ends', () => {
		const duration = 60;
		const entries = [
			baseEntry({
				durationSeconds: duration,
				gainPoints: [
					{ whenSeconds: 0, value: 0 },
					{ whenSeconds: 2, value: 1 },
					{ whenSeconds: 57, value: 1 },
					{ whenSeconds: 60, value: 0 }
				]
			})
		];
		const sources = new Map([[sourceKey('src-1'), makeSource('src-1', duration)]]);
		const pieces = planAudioSplice(entries, duration, sources);

		expect(pieces.map((p) => p.kind)).toEqual(['encode', 'copy', 'encode']);
		const [head, mid, tail] = pieces;
		expect(head!.firstPacket).toBe(0);
		expect(mid!.kind).toBe('copy');
		expect(mid!.endPacket - mid!.firstPacket).toBeGreaterThan(2500);
		expect(tail!.endPacket).toBe(Math.ceil((duration * RATE) / AAC_FRAME_SAMPLES) + 1);
	});

	it('copies stretches between short timer beeps every 45 s', () => {
		const duration = 180;
		const beeps: MixEntry[] = [45, 90, 135].map((whenSeconds, idx) =>
			baseEntry({
				itemId: `beep-${idx}`,
				mediaId: '',
				tone: { frequency: 880, seconds: 0.24, volume: 0.2 },
				whenSeconds,
				durationSeconds: 0.24,
				gainPoints: [{ whenSeconds, value: 1 }]
			})
		);
		const entries = [baseEntry({ durationSeconds: duration }), ...beeps];
		const sources = new Map([
			[sourceKey('src-1'), makeSource('src-1', duration, -AAC_FRAME_SAMPLES)]
		]);
		const pieces = planAudioSplice(entries, duration, sources);

		const copied = pieces.filter((p) => p.kind === 'copy');
		const encoded = pieces.filter((p) => p.kind === 'encode');
		expect(copied).toHaveLength(4);
		// Starts copying right from packet 0 because source has -1024 priming at t=0
		expect(copied[0]!.firstPacket).toBe(0);
		const totalPackets = Math.ceil((duration * RATE) / AAC_FRAME_SAMPLES) + 1;
		const copiedPackets = copied.reduce((s, p) => s + (p.endPacket - p.firstPacket), 0);
		expect(copiedPackets / totalPackets).toBeGreaterThan(0.96);
		expect(encoded.length).toBeGreaterThanOrEqual(3);
	});

	it('falls back to full encode when gain is non-unity or effects/speed change apply', () => {
		const duration = 30;
		const sources = new Map([[sourceKey('src-1'), makeSource('src-1', duration)]]);
		const quiet = planAudioSplice(
			[baseEntry({ durationSeconds: duration, gainPoints: [{ whenSeconds: 0, value: 0.5 }] })],
			duration,
			sources
		);
		expect(quiet).toHaveLength(1);
		expect(quiet[0]!.kind).toBe('encode');

		const fast = planAudioSplice(
			[baseEntry({ durationSeconds: duration, playbackRate: 1.25 })],
			duration,
			sources
		);
		expect(fast).toHaveLength(1);
		expect(fast[0]!.kind).toBe('encode');
	});
});

describe('refineSpliceBoundaries', () => {
	it('shifts boundaries off short blocks and records adjacent window shapes', () => {
		const duration = 30;
		const entries = [
			baseEntry({
				durationSeconds: duration,
				gainPoints: [
					{ whenSeconds: 0, value: 0 },
					{ whenSeconds: 2, value: 1 },
					{ whenSeconds: 28, value: 1 },
					{ whenSeconds: 30, value: 0 }
				]
			})
		];
		const sources = new Map([[sourceKey('src-1'), makeSource('src-1', duration)]]);
		const planned = planAudioSplice(entries, duration, sources);
		const copy0 = planned[1]!;
		expect(copy0.kind).toBe('copy');
		if (copy0.kind !== 'copy') return;

		const srcStart = copy0.sourceFirstPacket;
		const srcEnd = srcStart + (copy0.endPacket - copy0.firstPacket);
		const refined = refineSpliceBoundaries(planned, (_piece, idx) => {
			if (idx === srcStart) return { windowSequence: WINDOW_EIGHT_SHORT, windowShape: SHAPE_SINE };
			if (idx === srcEnd - 1) return { windowSequence: WINDOW_LONG_START, windowShape: SHAPE_SINE };
			return { windowSequence: WINDOW_ONLY_LONG, windowShape: SHAPE_KBD };
		});

		expect(refined.map((p) => p.kind)).toEqual(['encode', 'copy', 'encode']);
		const [head, mid, tail] = refined;
		expect(mid!.firstPacket).toBe(copy0.firstPacket + 2);
		expect(mid!.endPacket).toBe(copy0.endPacket - 2);
		if (head!.kind === 'encode' && tail!.kind === 'encode') {
			expect(head.nextCopiedPrevWindowShape).toBe(SHAPE_KBD);
			expect(tail.prevCopiedWindowShape).toBe(SHAPE_KBD);
		}
	});
});

describe('sliceEntriesForWindow', () => {
	it('shifts source offset and gain points into the sliced window', () => {
		const entries = [
			baseEntry({
				durationSeconds: 100,
				gainPoints: [
					{ whenSeconds: 0, value: 1 },
					{ whenSeconds: 97, value: 1 },
					{ whenSeconds: 100, value: 0 }
				]
			})
		];
		const sliced = sliceEntriesForWindow(entries, 96, 100);
		expect(sliced).toHaveLength(1);
		expect(sliced[0]!.whenSeconds).toBe(0);
		expect(sliced[0]!.sourceOffsetSeconds).toBe(96);
		expect(sliced[0]!.durationSeconds).toBe(4);
		expect(sliced[0]!.gainPoints).toEqual([
			{ whenSeconds: 0, value: 1 },
			{ whenSeconds: 1, value: 1 },
			{ whenSeconds: 4, value: 0 }
		]);
	});
});
