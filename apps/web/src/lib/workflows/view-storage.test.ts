import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_PANES,
	readCanvasPositions,
	readStepPanes,
	writeCanvasPositions,
	writeStepPanes
} from './view-storage';

const storageData = new Map<string, string>();

function installMemoryLocalStorage() {
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => storageData.get(key) ?? null,
		setItem: (key: string, value: string) => void storageData.set(key, String(value)),
		removeItem: (key: string) => void storageData.delete(key),
		clear: () => storageData.clear(),
		key: (index: number) => [...storageData.keys()][index] ?? null,
		get length() {
			return storageData.size;
		}
	});
}

describe('workflow view-storage', () => {
	beforeEach(() => {
		storageData.clear();
		installMemoryLocalStorage();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('returns DEFAULT_PANES on first run without calling JSON.parse', () => {
		const parseSpy = vi.spyOn(JSON, 'parse');
		expect(readStepPanes(true)).toEqual(DEFAULT_PANES);
		expect(parseSpy).not.toHaveBeenCalled();
	});

	it('round-trips valid canvas positions and step panes and ignores malformed data', () => {
		const positions = { step1: { x: 120, y: 240 } };
		expect(writeCanvasPositions('ws-1', 'wf-1', positions, true)).toBe(true);
		expect(readCanvasPositions('ws-1', 'wf-1', true)).toEqual(positions);

		const panes = { input: 0.35, output: 0.4, trigger: 0.55 };
		writeStepPanes(panes, true);
		expect(readStepPanes(true)).toEqual(panes);

		storageData.set('openpost-workflow-step-panes', '{not-json');
		expect(readStepPanes(true)).toEqual(DEFAULT_PANES);

		storageData.set(
			'openpost-workflow-step-panes',
			JSON.stringify({ input: 0.99, output: 0.3, trigger: 0.5 })
		);
		expect(readStepPanes(true)).toEqual(DEFAULT_PANES);
	});

	it('handles blocked localStorage cleanly without throwing', () => {
		const throwSecurityError = () => {
			throw new DOMException('The operation is insecure.', 'SecurityError');
		};
		vi.stubGlobal('localStorage', {
			getItem: throwSecurityError,
			setItem: throwSecurityError,
			removeItem: throwSecurityError,
			clear: throwSecurityError,
			key: throwSecurityError,
			length: 0
		});

		expect(readCanvasPositions('ws-1', 'wf-1', true)).toEqual({});
		expect(writeCanvasPositions('ws-1', 'wf-1', { step1: { x: 1, y: 2 } }, true)).toBe(false);
		expect(readStepPanes(true)).toEqual(DEFAULT_PANES);
		expect(() => writeStepPanes({ input: 0.3, output: 0.3, trigger: 0.5 }, true)).not.toThrow();
	});
});
