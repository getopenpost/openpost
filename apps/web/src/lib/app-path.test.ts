import { expect, it } from 'vitest';
import { resolveAppPath } from './app-path.ts';

it('keeps concrete paths verbatim instead of reading them as route IDs', () => {
	expect(resolveAppPath('/u/(alice)?tab=posts#top')).toBe('/u/(alice)?tab=posts#top');
	expect(resolveAppPath('/settings?tab=profile')).toBe('/settings?tab=profile');
});

it('refuses paths that are not root-relative', () => {
	expect(() => resolveAppPath('https://example.com/')).toThrow();
	expect(() => resolveAppPath('//example.com/')).toThrow();
});
