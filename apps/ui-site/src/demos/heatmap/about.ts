import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Heatmap',
	group: 'Charts',
	summary: 'Finds the busy spots in a grid of days or hours.',
	source: '@openpost/ui/components/dither',
	recipes: ['decoration'],
	colors: ['chart1', 'chart2', 'chart3', 'chart4', 'chart5', 'mutedInk'],
	demos: [
		{ file: 'hours', title: 'Week by hour' },
		{ file: 'year', title: 'A year of days', wide: true }
	]
} satisfies About;
