import { SvelteSet } from 'svelte/reactivity';

export const DRAFT_SELECTION_LIMIT = 100;
export const DRAFT_PLAN_LIMIT = 20;

/** The drafts picked for one shared action. */
export class DraftSelection {
	active = $state(false);
	readonly #picked = new SvelteSet<string>();
	readonly ids = $derived([...this.#picked]);

	has = (id: string) => this.#picked.has(id);
	canPick = (id: string) => this.has(id) || this.#picked.size < DRAFT_SELECTION_LIMIT;

	toggle(id: string) {
		if (!this.canPick(id)) return;
		this.active = true;
		if (!this.#picked.delete(id)) this.#picked.add(id);
	}

	selectMany(ids: string[]) {
		this.active = true;
		for (const id of ids) {
			if (this.#picked.size >= DRAFT_SELECTION_LIMIT) break;
			this.#picked.add(id);
		}
	}

	deselectMany(ids: string[]) {
		for (const id of ids) this.#picked.delete(id);
	}

	retainOnly(ids: Set<string>) {
		for (const id of this.#picked) {
			if (!ids.has(id)) this.#picked.delete(id);
		}
	}

	remove = (id: string) => void this.#picked.delete(id);

	clear = () => {
		this.active = false;
		this.#picked.clear();
	};
}
