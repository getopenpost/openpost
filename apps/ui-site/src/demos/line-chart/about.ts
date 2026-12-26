import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Line chart',
	group: 'Charts',
	summary: 'Compares how several things move over time.',
	source: '@openpost/ui/components/dither',
	recipes: ['decoration'],
	colors: ['chart1', 'chart2', 'chart3', 'chart4', 'chart5', 'border', 'mutedInk'],
	demos: [
		{ file: 'followers', title: 'Two series' },
		{ file: 'usual', title: 'Against a range', wide: true }
	]
} satisfies About;
