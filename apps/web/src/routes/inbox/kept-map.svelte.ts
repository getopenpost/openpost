import { SvelteMap } from 'svelte/reactivity';
import { auth } from '#lib/stores/auth.ts';
import {
	readSessionStorage,
	removeSessionStorage,
	writeSessionStorage
} from '#lib/safe-storage.ts';

/**
 * A map that survives a reload of this tab. Phones drop background tabs, and words
 * someone wrote to a person must still be there when they come back.
 */
export class KeptMap<Value> extends SvelteMap<string, Value> {
	#key = '';
	#keep: (value: Value) => boolean;

	constructor(
		workspaceId: string,
		name: string,
		isValue: (value: unknown) => value is Value,
		keep: (value: Value) => boolean = () => true
	) {
		super();
		this.#keep = keep;
		const actorId = auth.captureIdentity()?.userID;
		if (!actorId || !workspaceId) return;
		const key = `openpost:inbox:${actorId}:${workspaceId}:${name}`;
		try {
			const saved: unknown = JSON.parse(readSessionStorage(key) ?? '{}');
			if (saved && typeof saved === 'object')
				for (const [id, value] of Object.entries(saved)) if (isValue(value)) super.set(id, value);
		} catch {
			removeSessionStorage(key);
		}
		this.#key = key;
	}

	override set(id: string, value: Value) {
		super.set(id, value);
		this.#save();
		return this;
	}

	override delete(id: string) {
		const deleted = super.delete(id);
		if (deleted) this.#save();
		return deleted;
	}

	#save() {
		if (!this.#key) return;
		const kept = [...this].filter(([, value]) => this.#keep(value));
		if (kept.length) writeSessionStorage(this.#key, JSON.stringify(Object.fromEntries(kept)));
		else removeSessionStorage(this.#key);
	}
}

export const isText = (value: unknown): value is string => typeof value === 'string';
