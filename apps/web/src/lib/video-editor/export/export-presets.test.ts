import { describe, expect, test } from 'vitest';
import {
	exportOutcomes,
	exportResolutions,
	matchOutcome,
	outcomeSettings,
	resolutionLabel
} from './export-presets';

describe('export outcome presets', () => {
	test('offers vertical outcome on vertical canvases and keeps it selected when chosen', () => {
		const context = { width: 1080, height: 1920 };
		expect(exportOutcomes(context)).toContain('vertical');
		const verticalSettings = outcomeSettings('vertical', context);
		expect(matchOutcome(verticalSettings, context)).toBe('recommended');
		expect(matchOutcome(verticalSettings, context, 'vertical')).toBe('vertical');
	});

	test('drops preferred outcome when settings no longer match it', () => {
		const context = { width: 1080, height: 1920 };
		const smallSettings = outcomeSettings('small', context);
		expect(matchOutcome(smallSettings, context, 'vertical')).toBe('small');
	});

	test('prefers source outcome when instant source settings apply', () => {
		const context = {
			width: 1080,
			height: 1920,
			source: { format: 'mp4' as const, codec: 'avc' as const }
		};
		expect(exportOutcomes(context)[0]).toBe('source');
		expect(matchOutcome(outcomeSettings('source', context), context)).toBe('source');
	});

	test('offers 4K for a smaller sequence, in its own shape', () => {
		expect(exportResolutions(1920, 1080)).toEqual(['3840x2160', '1280x720', '854x480']);
		expect(exportResolutions(1080, 1920)[0]).toBe('2160x3840');
		expect(exportResolutions(1080, 1080)[0]).toBe('2160x2160');
		expect(exportResolutions(3840, 2160)).toEqual(['1920x1080', '1280x720', '854x480']);
		expect(resolutionLabel('3840x2160')).toBe('4K · 3840 × 2160');
		expect(resolutionLabel('1920x1080')).toBe('1920 × 1080');
	});
});
