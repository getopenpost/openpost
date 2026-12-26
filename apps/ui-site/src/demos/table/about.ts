import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Table',
	group: 'Components',
	summary: 'Numbers people compare across rows. Use a list for things people open.',
	source: '@openpost/ui/components/table',
	recipes: ['table'],
	colors: ['ink', 'mutedInk', 'border', 'surfaceSunken'],
	demos: [
		{ file: 'links', title: 'Rows and numbers' },
		{ file: 'totals', title: 'Totals and caption' }
	]
} satisfies About;
