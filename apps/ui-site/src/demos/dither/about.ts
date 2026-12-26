import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Dither surfaces',
	group: 'Components',
	summary: 'Texture for large quiet areas. It never sits behind text people need to read.',
	source: '@openpost/ui/components/dither',
	recipes: ['decoration'],
	colors: ['canvas', 'surface', 'actionFocal', 'chart1', 'chart2', 'chart3', 'chart4', 'chart5'],
	demos: [
		{ file: 'fade', title: 'Fade' },
		{ file: 'wave', title: 'Wave' },
		{
			file: 'shader',
			title: 'Moving field',
			note: 'It stops offscreen and with reduced motion.',
			wide: true
		}
	]
} satisfies About;
