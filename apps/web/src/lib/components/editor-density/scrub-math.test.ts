import { describe, expect, it, vi } from 'vitest';
import { ControlGesture } from './control-gesture';
import {
	clampValue,
	decimalsForStep,
	formatNumber,
	nudgeValue,
	parseNumber,
	scrubValue,
	stepsFromPixels
} from './scrub-math';

describe('stepsFromPixels', () => {
	it('counts one step per 4px from the press pixel', () => {
		expect(stepsFromPixels(0)).toBe(0);
		expect(stepsFromPixels(3)).toBe(1);
		expect(stepsFromPixels(4)).toBe(1);
		expect(stepsFromPixels(8)).toBe(2);
		expect(stepsFromPixels(-4)).toBe(-1);
		// Symmetric rounding: -6px is exactly -1.5 steps, rounding away from zero.
		expect(stepsFromPixels(-6)).toBe(-2);
		expect(stepsFromPixels(-7)).toBe(-2);
		expect(stepsFromPixels(2)).toBe(1);
		expect(stepsFromPixels(-2)).toBe(-1);
	});

	it('applies Shift x10 and Alt x0.1 stride modifiers', () => {
		expect(stepsFromPixels(4, { shift: true })).toBe(10);
		expect(stepsFromPixels(40, { alt: true })).toBe(1);
		expect(stepsFromPixels(4, { shift: true, alt: true })).toBe(1);
	});
});

describe('scrubValue', () => {
	it('restores the exact start value at the press pixel', () => {
		expect(scrubValue(10.3, 0, 0.5)).toBe(10.3);
		expect(scrubValue(10.3, 1, 0.5)).toBe(10.3);
	});

	it('moves in whole steps without floating-point noise and clamps to bounds', () => {
		expect(scrubValue(10, 8, 1)).toBe(12);
		expect(scrubValue(10, -4, 2.5)).toBe(7.5);
		expect(scrubValue(0.1, 8, 0.1)).toBe(0.3);
		expect(scrubValue(98, 40, 1, {}, 0, 100)).toBe(100);
		expect(scrubValue(2, -40, 1, {}, 0, 100)).toBe(0);
	});
});

describe('nudgeValue', () => {
	it('nudges one step per arrow press, Shift x10 and Alt x0.1', () => {
		expect(nudgeValue(10, 1, 1)).toBe(11);
		expect(nudgeValue(10, -1, 0.5)).toBe(9.5);
		expect(nudgeValue(10, 1, 1, { shift: true })).toBe(20);
		expect(nudgeValue(10, 1, 1, { alt: true })).toBe(10.1);
		expect(nudgeValue(0, -1, 1, {}, 0)).toBe(0);
	});
});

describe('clampValue and decimals', () => {
	it('clamps only against provided bounds', () => {
		expect(clampValue(5)).toBe(5);
		expect(clampValue(-5, 0)).toBe(0);
		expect(clampValue(150, undefined, 100)).toBe(100);
	});

	it('derives display decimals from the step', () => {
		expect(decimalsForStep(1)).toBe(0);
		expect(decimalsForStep(10)).toBe(0);
		expect(decimalsForStep(0.1)).toBe(1);
		expect(decimalsForStep(0.05)).toBe(2);
		expect(decimalsForStep(1e-7)).toBe(7);
	});
});

describe('formatNumber', () => {
	it('uses the interface locale separator, Latin digits and no grouping', () => {
		expect(formatNumber(1.05, 2, 'en-US')).toBe('1.05');
		expect(formatNumber(1.05, 2, 'de-DE')).toBe('1,05');
		expect(formatNumber(12345.5, 1, 'en-US')).toBe('12345.5');
	});

	it('never renders negative zero', () => {
		expect(formatNumber(-0.0001, 2, 'en-US')).toBe('0.00');
		expect(formatNumber(1.235, 2, 'en-US')).toBe('1.24');
	});
});

describe('parseNumber', () => {
	it('reads either decimal separator, the Unicode minus, Arabic-Indic digits and the unit', () => {
		expect(parseNumber('3.5')).toBe(3.5);
		expect(parseNumber('3,5')).toBe(3.5);
		expect(parseNumber('−12')).toBe(-12);
		expect(parseNumber('٣٫٥')).toBe(3.5);
		expect(parseNumber('12 px', { unit: 'px' })).toBe(12);
		expect(parseNumber('-6dB', { unit: 'dB' })).toBe(-6);
	});

	it('rejects empty, partial and non-finite input', () => {
		expect(parseNumber('')).toBeNull();
		expect(parseNumber('   ')).toBeNull();
		expect(parseNumber('abc')).toBeNull();
		expect(parseNumber('12px')).toBeNull();
		expect(parseNumber('1.2.3')).toBeNull();
		expect(parseNumber('Infinity')).toBeNull();
		expect(parseNumber('NaN')).toBeNull();
	});
});

describe('ControlGesture', () => {
	function gestureWith(bounds = { min: 0, max: 10 }) {
		const calls: string[] = [];
		const gesture = new ControlGesture(
			() => ({
				onbegin: () => calls.push('begin'),
				oninput: (value) => calls.push(`input ${value}`),
				oncommit: (value) => calls.push(`commit ${value}`),
				oncancel: () => calls.push('cancel')
			}),
			() => bounds
		);
		return { gesture, calls };
	}

	it('turns a drag of many moves into one begin and one commit', () => {
		const { gesture, calls } = gestureWith();
		for (const value of [1, 2, 2, 3, 12]) gesture.input(value);
		gesture.release();

		expect(calls).toEqual(['begin', 'input 1', 'input 2', 'input 3', 'input 10', 'commit 10']);
		expect(gesture.active).toBe(false);
		expect(gesture.live).toBeNull();
	});

	it('begins before a commit that had no preview, such as a typed value', () => {
		const { gesture, calls } = gestureWith();
		gesture.commit(-4);

		expect(calls).toEqual(['begin', 'commit 0']);
	});

	it('cancels an abandoned gesture once and ignores stray releases', () => {
		const { gesture, calls } = gestureWith();
		gesture.input(5);
		gesture.cancel();
		gesture.cancel();
		gesture.release();

		expect(calls).toEqual(['begin', 'input 5', 'cancel']);
	});

	it('treats a non-finite commit as a cancel', () => {
		const onlive = vi.fn();
		const commits: number[] = [];
		const gesture = new ControlGesture(
			() => ({ oncommit: (value) => commits.push(value) }),
			() => ({}),
			onlive
		);
		gesture.input(3);
		gesture.commit(Number.NaN);

		expect(commits).toEqual([]);
		expect(onlive.mock.calls).toEqual([[3], [null]]);
	});
});
