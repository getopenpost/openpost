import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Donut chart',
	group: 'Charts',
	summary: 'Parts of a whole, when there are only a few.',
	source: '@openpost/ui/components/dither',
	recipes: ['decoration'],
	colors: ['chart1', 'chart2', 'chart3', 'chart4', 'chart5', 'ink', 'mutedInk'],
	demos: [
		{ file: 'audience', title: 'Donut' },
		{ file: 'pie', title: 'Pie' }
	]
} satisfies About;
