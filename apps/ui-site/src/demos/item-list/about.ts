import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Item list',
	group: 'Components',
	summary: 'Rows of things people open. The “…” button and a right click show the same menu.',
	source: '@openpost/web/lib/components/item-list.svelte',
	recipes: ['list', 'popover', 'badge'],
	colors: ['ink', 'mutedInk', 'border', 'surface', 'actionPrimary', 'focus'],
	demos: [
		{ file: 'posts', title: 'Posts', note: 'Favorite or delete a post from its menu.', wide: true },
		{ file: 'select', title: 'Select several', wide: true },
		{ file: 'empty', title: 'Nothing left', note: 'Archive the last link.', wide: true }
	]
} satisfies About;
