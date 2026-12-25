import { describe, expect, test } from 'vitest';
import { exportOutcomes, matchOutcome, outcomeSettings } from './export-presets';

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
});
