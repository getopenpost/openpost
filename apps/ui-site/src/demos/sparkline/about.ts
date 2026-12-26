import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Sparkline',
	group: 'Charts',
	summary: 'A trend beside its number, small enough for a row.',
	source: '@openpost/ui/components/dither',
	recipes: ['decoration'],
	colors: ['chart1', 'chart2', 'chart3', 'chart4', 'chart5'],
	demos: [{ file: 'accounts', title: 'In rows' }]
} satisfies About;
