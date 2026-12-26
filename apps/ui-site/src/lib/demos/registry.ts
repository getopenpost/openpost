import type { ThemeColorToken, ThemeComponentRecipe } from '@openpost/ui/themes/contracts';
import type { Component } from 'svelte';

/** OpenPost holds the parts that only make sense beside social posts and editors. */
const GROUPS = ['Components', 'Charts', 'OpenPost'] as const;

/** A component's page. It lives beside its demos, in `src/demos/<slug>/about.ts`. */
export interface About {
	name: string;
	group: (typeof GROUPS)[number];
	/** One line on when to use it. */
	summary: string;
	/** Where it is imported from. */
	source: string;
	/** Files in the same folder, in the order the page shows them. The first is also on the home page. */
	demos: { file: string; title: string; note?: string; wide?: boolean }[];
	/** The parts of a theme that change it. The theme panel offers these first on its page. */
	recipes?: ThemeComponentRecipe[];
	colors?: ThemeColorToken[];
}

export interface Entry extends About {
	slug: string;
}

export interface Code {
	text: string;
	html: string;
}

const abouts = import.meta.glob<About>('../../demos/*/about.ts', {
	eager: true,
	import: 'default'
});
const demos = import.meta.glob<Component>('../../demos/*/*.svelte', { import: 'default' });
const codes = import.meta.glob<Code>('../../demos/*/*.svelte', {
	import: 'default',
	query: '?code'
});

export const entries: Entry[] = Object.entries(abouts)
	.map(([path, about]) => ({ ...about, slug: path.split('/').at(-2)! }))
	.sort((a, b) => a.name.localeCompare(b.name));

export const groups = GROUPS.map((name) => ({
	name,
	entries: entries.filter(({ group }) => group === name)
})).filter((group) => group.entries.length > 0);

function read<Value>(from: Record<string, () => Promise<Value>>, slug: string, file: string) {
	const load = from[`../../demos/${slug}/${file}.svelte`];
	if (!load) throw new Error(`src/demos/${slug}/about.ts names ${file}.svelte, which is missing`);
	return load();
}

export const loadDemo = (slug: string, file: string) => read(demos, slug, file);
export const loadCode = (slug: string, file: string) => read(codes, slug, file);
