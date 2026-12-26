import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Section header',
	group: 'Components',
	summary: 'The name of a part of a page, with its actions beside it.',
	source: '@openpost/web/lib/components/section-header.svelte',
	recipes: ['button'],
	colors: ['ink', 'mutedInk'],
	demos: [
		{ file: 'actions', title: 'With an action', wide: true },
		{ file: 'icon', title: 'With an icon', wide: true }
	]
} satisfies About;
