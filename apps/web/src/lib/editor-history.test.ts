import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorHistory } from './editor-history';

describe('OpenPost Image Editor command history', () => {
	afterEach(() => vi.useRealTimers());

	it('coalesces continuous edits with the same key', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-24T10:00:00Z'));
		const history = new EditorHistory<{ x: number }>(structuredClone);
		const first = history.execute(
			{ x: 0 },
			{
				label: 'Move',
				coalesceKey: 'layer-1-transform',
				apply: () => ({ x: 10 }),
				revert: () => ({ x: 0 })
			}
		);
		vi.advanceTimersByTime(100);
		const second = history.execute(first, {
			label: 'Move',
			coalesceKey: 'layer-1-transform',
			apply: () => ({ x: 20 }),
			revert: () => first
		});
		expect(history.undo(second)).toEqual({ x: 0 });
		expect(history.redo({ x: 0 })).toEqual({ x: 20 });
	});

	it('does not record or clear redo history for a no-op command', () => {
		const history = new EditorHistory<{ x: number }>(structuredClone);
		const moved = history.execute(
			{ x: 1 },
			{
				label: 'Move',
				apply: () => ({ x: 2 }),
				revert: () => ({ x: 1 })
			}
		);
		const original = history.undo(moved);
		const unchanged = history.execute(original, {
			label: 'No-op',
			apply: (value) => value,
			revert: (value) => value
		});

		expect(unchanged).toBe(original);
		expect(history.lastExecutionChanged).toBe(false);
		expect(history.canUndo).toBe(false);
		expect(history.canRedo).toBe(true);
	});

	it('evicts the oldest snapshots when the measured byte budget is exceeded', () => {
		const history = new EditorHistory<string>(
			(value) => value,
			100,
			(left, right) => left === right,
			24,
			(value) => value.length
		);
		let value = 'aaaa';
		for (const next of ['bbbb', 'cccc', 'dddd', 'eeee']) {
			value = history.execute(value, {
				label: 'Replace',
				apply: () => next,
				revert: (current) => current
			});
		}

		expect(history.estimatedSizeBytes).toBeLessThanOrEqual(24);
		expect(history.entryCount).toBe(3);
		expect(history.undo(value)).toBe('dddd');
	});

	it('keeps immutable gesture states by reference through undo and redo', () => {
		const clone = vi.fn((value: { pages: object[] }) => structuredClone(value));
		const history = new EditorHistory<{ pages: object[] }>(clone);
		const page = { id: 'unaffected' };
		const before = { pages: [page, { color: 0 }] };
		const after = { pages: [page, { color: 1 }] };

		history.checkpointShared('Color', before, after, 32);

		expect(clone).not.toHaveBeenCalled();
		expect(history.undo(after)).toBe(before);
		expect(history.redo(before)).toBe(after);
		expect(history.estimatedSizeBytes).toBe(32);
	});
});

it('keeps the original redo state when callers mutate the value returned by a command', () => {
	const history = new EditorHistory<{ x: number }>(structuredClone);
	const moved = history.execute(
		{ x: 0 },
		{ label: 'Move', apply: () => ({ x: 2 }), revert: () => ({ x: 0 }) }
	);
	moved.x = 3;
	expect(history.redo(history.undo(moved))).toEqual({ x: 2 });
});

it('keeps an undo boundary after branching from a recent shared gesture', () => {
	const history = new EditorHistory<number>(structuredClone);
	history.checkpointShared('Drag', 0, 1, 16, 'drag');
	history.checkpointShared('Resize', 1, 2, 16);
	const restored = history.undo(2);
	history.checkpointShared('Drag', restored, 3, 16, 'drag');
	expect(history.undo(3)).toBe(1);
});

it('does not let invalid shared byte estimates disable the budget', () => {
	const history = new EditorHistory<number>(structuredClone, 10, Object.is, 24);
	history.checkpointShared('a', 0, 1, NaN);
	history.checkpointShared('b', 1, 2, 20);
	history.checkpointShared('c', 2, 3, 20);
	expect(history.entryCount).toBe(1);
	expect(history.estimatedSizeBytes).toBe(20);
});
