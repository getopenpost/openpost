/** A change someone can take back. `settled` says whether it was saved in the end. */
export interface CalendarChange {
	settled: Promise<boolean> | true;
	undo: () => Promise<boolean> | boolean;
	redo: () => Promise<boolean> | boolean;
	/** Changes that end together, such as every step of one plan. */
	scope?: string;
}

const LIMIT = 50;

/** The changes made on the calendar, so the keyboard takes back what the Undo in a message does. */
export class MoveHistory {
	#done: CalendarChange[] = [];
	#undone: CalendarChange[] = [];
	/** One at a time, in the order they were pressed. */
	#turn: Promise<unknown> = Promise.resolve();

	push(change: CalendarChange): void {
		this.#done = [...this.#done, change].slice(-LIMIT);
		this.#undone = [];
	}

	/** Takes back one change, the last one unless a message names an older one. */
	undo(change?: CalendarChange): void {
		this.#queue(async () => {
			const found = change ?? this.#done.at(-1);
			if (!found || !this.#done.includes(found)) return;
			this.#done = this.#done.filter((entry) => entry !== found);
			// A change that was never saved has nothing to take back.
			if (!(await found.settled)) return;
			if (await found.undo()) this.#undone.push(found);
		});
	}

	redo(): void {
		this.#queue(async () => {
			const change = this.#undone.pop();
			if (change && (await change.redo())) this.#done.push(change);
		});
	}

	forget(scope?: string): void {
		const keep = (change: CalendarChange) => scope !== undefined && change.scope !== scope;
		this.#done = this.#done.filter(keep);
		this.#undone = this.#undone.filter(keep);
	}

	#queue(task: () => Promise<void>): void {
		this.#turn = this.#turn.then(task).catch(() => {});
	}
}
