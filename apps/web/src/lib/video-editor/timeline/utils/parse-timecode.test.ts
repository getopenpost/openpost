import { expect, it } from 'vitest';
import { parseTimecodeInput } from './parse-timecode';

it('reads seconds, minutes, timecode and relative jumps at 30 fps', () => {
	const at = (input: string, current = 300) => parseTimecodeInput(input, 30, current);
	expect(at('45')).toBe(1350);
	expect(at('12.5')).toBe(375);
	expect(at('1:30')).toBe(2700);
	expect(at('00:01:02:15')).toBe(1875);
	expect(at('1:02:15')).toBe(1875);
	expect(at('+2s')).toBe(360);
	expect(at('-10')).toBe(0);
	expect(at('+15f')).toBe(315);
});

it('rejects text it cannot read and frames past the frame rate', () => {
	expect(parseTimecodeInput('soon', 30, 0)).toBeNull();
	expect(parseTimecodeInput('', 30, 0)).toBeNull();
	expect(parseTimecodeInput('0:00:01:45', 30, 0)).toBeNull();
});
