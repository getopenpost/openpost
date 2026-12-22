import { describe, expect, it } from 'vitest';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { timerAudioEntries } from './audio';
import { timerValue, type TimerSettings } from './timer';

const disc: TimerSettings = {
	style: 'disc',
	direction: 'down',
	format: 'seconds'
};

function shown(settings: TimerSettings, durationInFrames: number, fps: number): string[] {
	return Array.from(
		{ length: durationInFrames },
		(_, frame) => timerValue(settings, frame, durationInFrames, fps).text
	);
}

describe('countdown without a finish hold', () => {
	it.each([30, 25, 60])('shows every second in full at %i fps and never reaches 0', (fps) => {
		expect(shown(disc, 3 * fps, fps)).toEqual(
			['3', '2', '1'].flatMap((digit) => Array<string>(fps).fill(digit))
		);
	});

	it('starts on the requested second at 29.97 fps', () => {
		const values = shown(disc, Math.round(45 * 29.97), 29.97);
		expect(values[0]).toBe('45');
		expect(values.at(-1)).toBe('1');
	});
});

it('keeps the finish state of a timer with a hold', () => {
	const held: TimerSettings = {
		...disc,
		finishHoldSeconds: 0.5,
		finishText: 'GO'
	};
	const values = shown(held, 45, 30);
	expect(values.slice(0, 30)).toEqual(Array<string>(30).fill('1'));
	expect(values.slice(30)).toEqual(Array<string>(15).fill('GO'));
});

describe('warning beeps', () => {
	const track: TimelineTrack = {
		id: 'v1',
		name: 'V1',
		kind: 'video',
		height: 60,
		order: 0,
		visible: true,
		locked: false,
		muted: false,
		solo: false
	};
	function beeps(timer: TimerSettings, seconds: number) {
		const item: TimelineItem = {
			id: 'timer',
			trackId: track.id,
			type: 'text',
			label: 'Timer',
			from: 60,
			durationInFrames: seconds * 30,
			timer: { ...timer, warningSound: true }
		};
		return timerAudioEntries(item, track, 30).map((entry) => ({
			at: Number(entry.whenSeconds.toFixed(3)),
			seconds: Number(entry.durationSeconds.toFixed(3)),
			frequency: entry.tone?.frequency,
			volume: entry.tone?.volume
		}));
	}

	it('plays three equal disc beeps after the digits change and none at zero', () => {
		const tone = { seconds: 0.24, frequency: 1335, volume: 0.22 };
		expect(beeps(disc, 15)).toEqual([
			{ at: 14.12, ...tone },
			{ at: 15.12, ...tone },
			{ at: 16.12, ...tone }
		]);
	});

	it('keeps the original cue for other styles and applies authored tones', () => {
		const ring: TimerSettings = {
			...disc,
			style: 'ring',
			finishHoldSeconds: 0.5
		};
		expect(beeps(ring, 4)).toEqual([
			{ at: 2.5, seconds: 0.12, frequency: 880, volume: 0.2 },
			{ at: 3.5, seconds: 0.12, frequency: 880, volume: 0.2 },
			{ at: 4.5, seconds: 0.12, frequency: 880, volume: 0.2 },
			{ at: 5.5, seconds: 0.12, frequency: 1320, volume: 0.2 }
		]);
		expect(
			beeps({ ...disc, toneFrequency: 1000, toneSeconds: 0.1, toneVolume: 0.5 }, 3).at(-1)
		).toEqual({ at: 4.12, seconds: 0.1, frequency: 1000, volume: 0.5 });
	});
});
