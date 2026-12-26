import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Segmented control',
	group: 'Components',
	summary: 'One choice out of a few that fit in a row. For more of them, use a select.',
	source: '@openpost/ui/components/segmented-control',
	colors: ['surfaceSunken', 'canvas', 'ink', 'mutedInk'],
	demos: [
		{ file: 'views', title: 'With counts' },
		{ file: 'fill', title: 'Full width' }
	]
} satisfies About;
