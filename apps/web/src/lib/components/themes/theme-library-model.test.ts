import { describe, expect, it } from 'vitest';
import { builtInThemeId, builtInThemeParts } from './theme-library-model';

const parts = (id: string) => builtInThemeParts({ kind: 'built_in', id, version: 1 });

describe('built-in theme ids', () => {
	it('reads a stored id as its style, colour, and background tone', () => {
		expect(parts('dither-orange')).toEqual({ style: 'dither', color: 'orange', tone: 'warm' });
		expect(parts('dither-orange-slate')).toEqual({
			style: 'dither',
			color: 'orange',
			tone: 'slate'
		});
		expect(parts('flat-blue')).toEqual({ style: 'flat', color: 'blue', tone: 'slate' });
		expect(parts('sharp-green')).toEqual({ style: 'sharp', color: 'green', tone: undefined });
	});

	it('rejects tones a style does not offer under their own id', () => {
		expect(parts('flat-blue-slate')).toBeUndefined();
		expect(parts('sharp-green-warm')).toBeUndefined();
		expect(parts('dither-orange-sepia')).toBeUndefined();
		expect(parts('dither-orange-slate-extra')).toBeUndefined();
	});

	it("keeps the plain id for a style's own tone", () => {
		expect(builtInThemeId('dither', 'orange', 'warm')).toBe('dither-orange');
		expect(builtInThemeId('dither', 'orange', 'gray')).toBe('dither-orange-gray');
		expect(builtInThemeId('flat', 'blue', 'slate')).toBe('flat-blue');
		expect(builtInThemeId('sharp', 'green', undefined)).toBe('sharp-green');
	});
});
