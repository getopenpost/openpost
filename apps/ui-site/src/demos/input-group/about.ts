import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Input group',
	group: 'Components',
	summary: 'A field with something fixed beside it: an icon, a unit or its own button.',
	source: '@openpost/ui/components/input-group',
	recipes: ['input'],
	colors: ['input', 'border', 'mutedInk', 'focus', 'actionQuiet'],
	demos: [
		{ file: 'search', title: 'Search' },
		{ file: 'address', title: 'Prefix' },
		{ file: 'reply', title: 'Text area with actions' }
	]
} satisfies About;
