import { expect, it } from 'vitest';
import { formatBytes } from './byte-size';

it('falls back to the default precision when the requested precision is invalid', () => {
	for (const maximumFractionDigits of [NaN, Infinity, -1, 999]) {
		expect(formatBytes(1536, { locale: 'en', maximumFractionDigits })).toBe('1.5 KB');
	}
});
