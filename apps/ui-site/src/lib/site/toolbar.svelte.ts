import type { Snippet } from 'svelte';

/** What a page adds to the bar above it. */
class Toolbar {
	controls = $state.raw<Snippet | undefined>();

	/** For a page's `$effect`: shows its controls until the page is left. */
	show(controls: Snippet): () => void {
		this.controls = controls;
		return () => {
			if (this.controls === controls) this.controls = undefined;
		};
	}
}

export const toolbar = new Toolbar();
