import { describe, expect, it } from 'vitest';
import { isDefaultTrackName } from './track-names';

describe('isDefaultTrackName', () => {
	it('treats numbered default names from any language as defaults', () => {
		expect(isDefaultTrackName('Visual 1', false)).toBe(true);
		expect(isDefaultTrackName('Visual 12', false)).toBe(true);
		expect(isDefaultTrackName('مرئي 2', false)).toBe(true);
		expect(isDefaultTrackName('Audio 3', true)).toBe(true);
	});

	it('keeps names people chose and names of the other kind', () => {
		expect(isDefaultTrackName('Interview', false)).toBe(false);
		expect(isDefaultTrackName('Visual 1 b-roll', false)).toBe(false);
		expect(isDefaultTrackName('Audio 1', false)).toBe(false);
	});
});
