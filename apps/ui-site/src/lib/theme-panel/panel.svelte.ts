import type { Entry } from '#lib/demos/registry.ts';

/** Whether the theme panel is open, and which component the page in front of it is about. */
class ThemePanel {
	open = $state(false);
	tab = $state<'basics' | 'details'>('basics');
	component = $state.raw<Entry | undefined>();

	/** For a page's `$effect`: names its component until the page is left. */
	about(entry: Entry): () => void {
		this.component = entry;
		return () => {
			if (this.component === entry) this.component = undefined;
		};
	}
}

export const panel = new ThemePanel();
