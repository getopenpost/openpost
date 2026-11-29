import { describe, expect, it } from 'vitest';
import { normalizeHex, parseHexColor } from '@openpost/ui/color';

describe('parseHexColor', () => {
	it('reads the ways people type and paste colors', () => {
		expect(parseHexColor('1B2A4A')).toBe('#1b2a4a');
		expect(parseHexColor(' #1B2A4A ')).toBe('#1b2a4a');
		expect(parseHexColor('fa0')).toBe('#ffaa00');
		expect(parseHexColor('#1b2a4aff')).toBe('#1b2a4a');
		expect(parseHexColor('rgb(27, 42, 74)')).toBe('#1b2a4a');
		expect(parseHexColor('rgb(27 42 74)')).toBe('#1b2a4a');
	});

	it('rejects values that are not opaque colors', () => {
		expect(parseHexColor('1b2a4')).toBeNull();
		expect(parseHexColor('#1b2a4a80')).toBeNull();
		expect(parseHexColor('rgb(300, 0, 0)')).toBeNull();
		expect(parseHexColor('navy')).toBeNull();
		expect(normalizeHex('navy', '#f97316')).toBe('#f97316');
	});
});
