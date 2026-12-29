import { afterEach, describe, expect, it, vi } from 'vitest';
import { DraftSaveSession } from './draft-save-session.svelte.ts';

function harness(options: { persist?: (snapshot: string) => Promise<number> } = {}) {
	const state = { draft: 'a' };
	const persisted: string[] = [];
	const applied: number[] = [];
	const failures: unknown[] = [];
	let revision = 0;
	const session = new DraftSaveSession<number>({
		initial: 'a',
		read: () => state.draft,
		persist:
			options.persist ??
			(async (snapshot) => {
				persisted.push(snapshot);
				return ++revision;
			}),
		onSaved: (result) => applied.push(result),
		onFailed: (cause) => failures.push(cause),
		delayMs: 100
	});
	return { state, session, persisted, applied, failures };
}

afterEach(() => {
	vi.useRealTimers();
});

describe('DraftSaveSession', () => {
	it('debounces autosave to the latest authored draft', async () => {
		vi.useFakeTimers();
		const { state, session, persisted } = harness();
		state.draft = 'b';
		const cancel = session.schedule();
		await vi.advanceTimersByTimeAsync(50);
		cancel();
		state.draft = 'c';
		session.schedule();
		await vi.advanceTimersByTimeAsync(100);
		expect(persisted).toEqual(['c']);
		expect(session.dirty).toBe(false);
	});

	it('flush waits for the save in flight and then saves newer edits in order', async () => {
		const first = Promise.withResolvers<number>();
		const calls: string[] = [];
		const { state, session, applied } = harness({
			persist: (snapshot) => {
				calls.push(snapshot);
				return calls.length === 1 ? first.promise : Promise.resolve(calls.length);
			}
		});
		state.draft = 'b';
		const inFlight = session.flush();
		expect(session.saving).toBe(true);
		state.draft = 'c';
		const flushed = session.flush();
		first.resolve(1);
		await Promise.all([inFlight, flushed]);
		expect(calls).toEqual(['b', 'c']);
		expect(applied).toEqual([1, 2]);
		expect(session.dirty).toBe(false);
		expect(session.saving).toBe(false);
	});

	it('flushes edits made while saving before a run can use the revision', async () => {
		const first = Promise.withResolvers<number>();
		const persist = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(2);
		const { state, session, applied } = harness({ persist });
		state.draft = 'first';
		const saving = session.flush();
		state.draft = 'second';
		first.resolve(1);
		await saving;
		expect(applied).toEqual([1, 2]);
		expect(persist).toHaveBeenLastCalledWith('second');
		expect(session.dirty).toBe(false);
	});

	it('reports failures, pauses autosave, and recovers on an explicit retry', async () => {
		vi.useFakeTimers();
		let fail = true;
		const persisted: string[] = [];
		const { state, session, failures } = harness({
			persist: async (snapshot) => {
				if (fail) throw new Error('conflict');
				persisted.push(snapshot);
				return 1;
			}
		});
		state.draft = 'b';
		await expect(session.flush()).rejects.toThrow('conflict');
		expect(session.failed).toBe(true);
		expect(failures).toHaveLength(1);

		session.schedule();
		await vi.advanceTimersByTimeAsync(500);
		expect(failures).toHaveLength(1);

		fail = false;
		await session.flush();
		expect(session.failed).toBe(false);
		expect(persisted).toEqual(['b']);
	});

	it('ignores a save that finishes after the draft was reloaded', async () => {
		const pending = Promise.withResolvers<number>();
		const { state, session, applied } = harness({ persist: () => pending.promise });
		state.draft = 'b';
		const stale = session.flush();
		state.draft = 'reloaded';
		session.reset('reloaded');
		pending.resolve(7);
		await stale;
		expect(applied).toEqual([]);
		expect(session.dirty).toBe(false);
	});
});
