import { expect, it } from 'vitest';
import { exportResolutions, resolutionLabel } from './export-presets';

it('offers 4K for a smaller sequence, in its own shape', () => {
	expect(exportResolutions(1920, 1080)).toEqual(['3840x2160', '1280x720', '854x480']);
	expect(exportResolutions(1080, 1920)[0]).toBe('2160x3840');
	expect(exportResolutions(1080, 1080)[0]).toBe('2160x2160');
	expect(exportResolutions(3840, 2160)).toEqual(['1920x1080', '1280x720', '854x480']);
	expect(resolutionLabel('3840x2160')).toBe('4K · 3840 × 2160');
	expect(resolutionLabel('1920x1080')).toBe('1920 × 1080');
});
