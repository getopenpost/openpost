import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Text',
	group: 'Components',
	summary: 'The type styles a theme sets. Pick one by its job, not its size.',
	source: '@openpost/ui/style.css',
	colors: ['ink', 'mutedInk'],
	demos: [
		{ file: 'page', title: 'On a page', wide: true },
		{ file: 'styles', title: 'Every style', wide: true }
	]
} satisfies About;
