import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportSpeedFactor, recordExportSpeed } from './export-speed';

describe('export speed', () => {
	beforeEach(() => {
		const values = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value)
		});
	});

	afterEach(() => vi.unstubAllGlobals());

	it('follows the model until an export of that kind finishes', () => {
		expect(exportSpeedFactor('instant')).toBe(1);
		recordExportSpeed('instant', 0.4, 5.6);
		expect(exportSpeedFactor('instant')).toBeCloseTo(14);
		expect(exportSpeedFactor('render')).toBe(1);
	});

	it('moves halfway towards each new measurement', () => {
		recordExportSpeed('render', 10, 20);
		recordExportSpeed('render', 10, 10);
		expect(exportSpeedFactor('render')).toBe(1.5);
	});
});
