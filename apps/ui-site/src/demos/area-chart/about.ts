import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Area chart',
	group: 'Charts',
	summary: 'How a total moves over time.',
	source: '@openpost/ui/components/dither',
	recipes: ['decoration'],
	colors: ['chart1', 'chart2', 'chart3', 'chart4', 'chart5', 'border', 'mutedInk'],
	demos: [
		{ file: 'views', title: 'One series' },
		{ file: 'stacked', title: 'Stacked', wide: true }
	]
} satisfies About;
