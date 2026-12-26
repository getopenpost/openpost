import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Bar chart',
	group: 'Charts',
	summary: 'Compares a handful of amounts.',
	source: '@openpost/ui/components/dither',
	recipes: ['decoration'],
	colors: ['chart1', 'chart2', 'chart3', 'chart4', 'chart5', 'border', 'mutedInk'],
	demos: [
		{ file: 'posts', title: 'One series' },
		{ file: 'layouts', title: 'Grouped and stacked', wide: true },
		{ file: 'fills', title: 'Fills', note: 'Textures tell series apart without color.', wide: true }
	]
} satisfies About;
