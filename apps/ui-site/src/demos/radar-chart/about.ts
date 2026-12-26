import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Radar chart',
	group: 'Charts',
	summary: 'The profile of two or three things on the same measures.',
	source: '@openpost/ui/components/dither',
	recipes: ['decoration'],
	colors: ['chart1', 'chart2', 'chart3', 'chart4', 'chart5', 'border', 'mutedInk'],
	demos: [{ file: 'profile', title: 'Two networks' }]
} satisfies About;
