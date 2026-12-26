import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Editor controls',
	group: 'OpenPost',
	summary: 'Small fields for panels beside a canvas. Drag a label or a number to change it.',
	source: '@openpost/web/lib/components/editor-density/index.ts',
	recipes: ['editorChrome', 'input', 'select', 'switch'],
	colors: [
		'surface',
		'ink',
		'mutedInk',
		'border',
		'field',
		'fieldInk',
		'fieldBorder',
		'actionPrimary',
		'focus'
	],
	demos: [
		{ file: 'panel', title: 'Properties panel', wide: true },
		{
			file: 'numbers',
			title: 'Numbers',
			note: 'With a slider when there is a range. Double-click a number to reset it.'
		},
		{
			file: 'choices',
			title: 'Choices',
			note: 'Segments for up to four options, a list for more.'
		},
		{ file: 'colors', title: 'Colors', note: 'Brand colors come first in the picker.' }
	]
} satisfies About;
