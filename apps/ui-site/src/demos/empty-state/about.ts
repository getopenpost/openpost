import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Empty state',
	group: 'Components',
	summary: 'Says what will be here and offers the first step.',
	source: '@openpost/web/lib/components/empty-state.svelte',
	recipes: ['emptyState', 'button', 'decoration'],
	colors: ['ink', 'mutedInk', 'surface', 'surfaceSunken', 'border', 'actionFocal'],
	demos: [
		{ file: 'posts', title: 'With an action', wide: true },
		{
			file: 'picture',
			title: 'With a drawing',
			note: 'For a whole page. It hints at what will fill it.',
			wide: true
		},
		{
			file: 'drop',
			title: 'A place for files',
			note: 'A dashed edge means it takes a drop.',
			wide: true
		}
	]
} satisfies About;
