import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Stat card',
	group: 'Charts',
	summary: 'One measure, how it changed and its recent trend.',
	source: '@openpost/ui/components/dither',
	recipes: ['decoration'],
	colors: [
		'surface',
		'border',
		'success',
		'danger',
		'chart1',
		'chart2',
		'chart3',
		'chart4',
		'chart5'
	],
	demos: [
		{ file: 'views', title: 'One measure' },
		{
			file: 'choose',
			title: 'Choose a measure',
			note: 'Each card is a button that picks what a chart shows.',
			wide: true
		}
	]
} satisfies About;
