import { SvelteSet } from 'svelte/reactivity';

/** The server takes this many drafts in one schedule. */
const LIMIT = 20;

/** The drafts picked for one shared action. */
export class DraftSelection {
	active = $state(false);
	readonly #picked = new SvelteSet<string>();
	readonly ids = $derived([...this.#picked]);

	has = (id: string) => this.#picked.has(id);
	canPick = (id: string) => this.has(id) || this.#picked.size < LIMIT;

	toggle(id: string) {
		if (!this.canPick(id)) return;
		this.active = true;
		if (!this.#picked.delete(id)) this.#picked.add(id);
	}

	remove = (id: string) => void this.#picked.delete(id);

	clear = () => {
		this.active = false;
		this.#picked.clear();
	};
}
