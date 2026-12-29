export interface DraftSaveSessionOptions<T> {
	/** The saved serialized draft the session starts from. */
	initial: string;
	/**
	 * Serializes the authored draft. Canvas placement is device-local and must stay out of this
	 * snapshot, so moving nodes never dirties or saves the draft.
	 */
	read: () => string;
	/** Persists one snapshot. Calls never overlap. */
	persist: (snapshot: string) => Promise<T>;
	/** Applies a persisted result unless a reset or dispose made it stale. */
	onSaved?: (result: T, snapshot: string) => void;
	/** Reports a failed save, including autosaves nobody awaits. */
	onFailed?: (cause: unknown) => void;
	delayMs?: number;
}

/**
 * Serializes draft saves for one editor. One save is in flight at a time; a flush waits for it and
 * saves again when the draft changed meanwhile. A reset starts a new epoch, so a save that started
 * before it cannot overwrite the newer baseline.
 */
export class DraftSaveSession<T> {
	saving = $state(false);
	failed = $state(false);
	#saved = $state('');
	#epoch = 0;
	#pending: Promise<void> | undefined;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#disposed = false;
	readonly #options: DraftSaveSessionOptions<T>;

	constructor(options: DraftSaveSessionOptions<T>) {
		this.#options = options;
		this.#saved = options.initial;
	}

	get dirty(): boolean {
		return this.#options.read() !== this.#saved;
	}

	/** Debounces an autosave of the current draft. Returns a function that cancels it. */
	schedule(): () => void {
		if (this.#disposed || this.failed || !this.dirty) return () => {};
		this.#clearTimer();
		const snapshot = this.#options.read();
		const timer = setTimeout(() => {
			this.#timer = undefined;
			if (this.#options.read() === snapshot) void this.flush().catch(() => {});
		}, this.#options.delayMs ?? 900);
		this.#timer = timer;
		return () => {
			if (this.#timer !== timer) return;
			clearTimeout(timer);
			this.#timer = undefined;
		};
	}

	/** Saves the current draft now, after any save in flight. Rejects when the save fails. */
	async flush(): Promise<void> {
		this.#clearTimer();
		if (this.#disposed) return;
		if (this.#pending) {
			await this.#pending;
			if (this.dirty) return this.flush();
			return;
		}
		if (!this.dirty) return;
		const snapshot = this.#options.read();
		const epoch = this.#epoch;
		this.saving = true;
		const task = this.#options.persist(snapshot).then((result) => {
			if (!this.#current(epoch)) return;
			this.#saved = snapshot;
			this.failed = false;
			this.#options.onSaved?.(result, snapshot);
		});
		this.#pending = task;
		try {
			await task;
		} catch (cause) {
			if (this.#current(epoch)) {
				this.failed = true;
				this.#options.onFailed?.(cause);
			}
			throw cause;
		} finally {
			this.#pending = undefined;
			this.saving = false;
		}
		if (this.#current(epoch) && this.dirty) return this.flush();
	}

	/** Adopts a freshly loaded draft as the saved baseline and clears a failed save. */
	reset(snapshot: string): void {
		this.#clearTimer();
		this.#epoch++;
		this.#saved = snapshot;
		this.failed = false;
	}

	dispose(): void {
		this.#clearTimer();
		this.#disposed = true;
	}

	#current(epoch: number): boolean {
		return !this.#disposed && epoch === this.#epoch;
	}

	#clearTimer(): void {
		if (this.#timer === undefined) return;
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}
}
