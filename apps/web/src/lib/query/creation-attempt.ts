import { captureQueryMutationSession } from './authorization-boundary';

// Keep generated defaults alongside the key so a retry sends the same request.
// Only pass non-secret inputs. Reset the attempt when a secret field changes.
export class CreationAttempt<T = void> {
	#pending?: { signature: string; key: string; defaults: T };

	begin<Input>(input: Input, defaults: T) {
		const signature = JSON.stringify([captureQueryMutationSession(), input]);
		if (this.#pending?.signature !== signature) {
			this.#pending = { signature, key: crypto.randomUUID(), defaults };
		}
		return this.#pending;
	}

	reset(key?: string) {
		if (!key || key === this.#pending?.key) this.#pending = undefined;
	}
}
