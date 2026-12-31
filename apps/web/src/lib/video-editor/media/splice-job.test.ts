import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { annexBNals, nalType } from '../export/avc/bits';
import { buildAvcC, parseSps, writeSps } from '../export/avc/parameter-sets';
import type { ProbedVideoStream } from '../export/instant-sources';
import { copyableDescription, isEditable, maxSpliceBitrate } from './splice-job';

function loadMainDescription() {
	const url = new URL('../export/fixtures/avc-reconstruct-main.264', import.meta.url);
	const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
	const spsNal = nals.find((nal) => nalType(nal) === 7)!;
	const ppsNal = nals.find((nal) => nalType(nal) === 8)!;
	return { spsNal, ppsNal, desc: buildAvcC(spsNal, [ppsNal]) };
}

function makeVideo(
	description: Uint8Array,
	bitrateBps: number,
	overrides: Partial<ProbedVideoStream> = {}
): ProbedVideoStream {
	return {
		trackIndex: 0,
		codec: 'avc',
		codedWidth: 1920,
		codedHeight: 1080,
		rotation: 0,
		fps: 30,
		colorKey: '',
		configKey: 'avc',
		keyframes: [0],
		closedCuts: null,
		duration: 10,
		packetTimes: [0],
		byteLength: Math.round((bitrateBps * 10) / 8),
		description,
		...overrides
	};
}

describe('maxSpliceBitrate and copyableDescription', () => {
	const { spsNal, ppsNal, desc } = loadMainDescription();

	it('scales bitrate ceilings by quality and pixel rate while refusing draft', () => {
		expect(
			maxSpliceBitrate({ width: 1920, height: 1080, fps: 30, bitrate: 4_000_000 }, 'draft')
		).toBe(0);
		expect(
			maxSpliceBitrate({ width: 1920, height: 1080, fps: 30, bitrate: 8_000_000 }, 'standard')
		).toBe(16_000_000);
		expect(
			maxSpliceBitrate({ width: 1920, height: 1080, fps: 60, bitrate: 8_000_000 }, 'standard')
		).toBeGreaterThan(22_000_000);
		expect(
			maxSpliceBitrate({ width: 3840, height: 2160, fps: 30, bitrate: 8_000_000 }, 'standard')
		).toBe(30_000_000);
		expect(
			maxSpliceBitrate({ width: 3840, height: 2160, fps: 30, bitrate: 16_000_000 }, 'high')
		).toBe(80_000_000);
	});

	it('accepts 1080p60 on standard and 4K30 phone bitrate on high while rejecting 4K30 on standard', () => {
		const sixtyVideo = makeVideo(desc, 17_850_000, { fps: 60 });
		expect(
			copyableDescription(
				sixtyVideo,
				{ width: 1920, height: 1080, fps: 60, bitrate: 8_000_000 },
				'standard'
			)
		).not.toBeNull();

		const phone4k = makeVideo(desc, 42_560_000, {
			codedWidth: 3840,
			codedHeight: 2160
		});
		expect(
			copyableDescription(
				phone4k,
				{ width: 3840, height: 2160, fps: 30, bitrate: 8_000_000 },
				'standard'
			)
		).toBeNull();
		expect(
			copyableDescription(
				phone4k,
				{ width: 3840, height: 2160, fps: 30, bitrate: 16_000_000 },
				'high'
			)
		).not.toBeNull();
	});

	it('refuses HDR (PQ, HLG, BT.2020, full-range) and rotated streams', () => {
		const sps = parseSps(spsNal);
		const settings = {
			width: 1920,
			height: 1080,
			fps: 30,
			bitrate: 16_000_000
		};
		for (const colour of [
			{ fullRange: true, primaries: 1, transfer: 1, matrix: 1 },
			{ fullRange: false, primaries: 9, transfer: 16, matrix: 9 },
			{ fullRange: false, primaries: 9, transfer: 18, matrix: 9 },
			{ fullRange: false, primaries: 6, transfer: 6, matrix: 6 }
		]) {
			const hdrDesc = buildAvcC(writeSps({ ...sps, colour }), [ppsNal]);
			expect(copyableDescription(makeVideo(hdrDesc, 8_000_000), settings, 'high')).toBeNull();
		}
		expect(
			copyableDescription(makeVideo(desc, 8_000_000, { rotation: 90 }), settings, 'high')
		).toBeNull();
	});

	it('marks B-frame streams as non-editable even when SPS omits maxReorderFrames', () => {
		expect(isEditable(makeVideo(desc, 8_000_000, { closedCuts: null }), desc)).toBe(true);
		expect(isEditable(makeVideo(desc, 8_000_000, { closedCuts: [0, 1] }), desc)).toBe(false);
	});
});
