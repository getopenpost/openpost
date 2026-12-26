import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Icons',
	group: 'Components',
	summary: 'Name what an icon means and the theme picks the drawing.',
	source: '@openpost/ui/themes/icons/index',
	colors: ['ink', 'mutedInk'],
	demos: [
		{
			file: 'common',
			title: 'Common icons',
			note: 'Change the icon pack in the theme panel to redraw them all.',
			wide: true
		},
		{
			file: 'size',
			title: 'Size and color',
			note: 'It follows the text around it until you give it a size or a color.'
		}
	]
} satisfies About;
