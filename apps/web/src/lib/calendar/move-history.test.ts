import { describe, expect, it, vi } from 'vitest';
import { MoveHistory, type CalendarChange } from './move-history.ts';

const settle = () => new Promise((resolve) => setTimeout(resolve));

function change(log: string[], name: string, extra: Partial<CalendarChange> = {}): CalendarChange {
	return {
		settled: true,
		undo: () => Boolean(log.push(`undo ${name}`)),
		redo: () => Boolean(log.push(`redo ${name}`)),
		...extra
	};
}

describe('MoveHistory', () => {
	it('walks back and forward through the changes', async () => {
		const log: string[] = [];
		const history = new MoveHistory();
		history.push(change(log, 'a'));
		history.push(change(log, 'b'));
		history.undo();
		history.undo();
		history.undo();
		history.redo();
		await settle();
		expect(log).toEqual(['undo b', 'undo a', 'redo a']);
	});

	it('waits for a save that is still on its way, and skips one that was refused', async () => {
		const log: string[] = [];
		const history = new MoveHistory();
		let save = (_saved: boolean) => {};
		history.push(change(log, 'refused', { settled: Promise.resolve(false) }));
		history.push(
			change(log, 'slow', { settled: new Promise<boolean>((resolve) => (save = resolve)) })
		);
		history.undo();
		await settle();
		expect(log).toEqual([]);
		save(true);
		history.undo();
		await settle();
		expect(log).toEqual(['undo slow']);
	});

	it('takes back the change a message names once, and forgets one scope', async () => {
		const log: string[] = [];
		const history = new MoveHistory();
		const first = change(log, 'first');
		history.push(first);
		history.push(change(log, 'step', { scope: 'plan' }));
		history.undo(first);
		history.undo(first);
		history.forget('plan');
		history.undo();
		await settle();
		expect(log).toEqual(['undo first']);
	});

	it('does not offer again what could not be taken back', async () => {
		const history = new MoveHistory();
		const redo = vi.fn(() => true);
		history.push({ settled: true, undo: () => false, redo });
		history.undo();
		history.redo();
		await settle();
		expect(redo).not.toHaveBeenCalled();
	});
});
