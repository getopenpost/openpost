import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Color picker',
	group: 'Components',
	summary: 'Every color people choose themselves, with brand and recent colors first.',
	source: '@openpost/ui/components/color-picker',
	recipes: ['input', 'popover'],
	colors: [
		'field',
		'fieldInk',
		'fieldBorder',
		'fieldHover',
		'fieldFocus',
		'focus',
		'surfaceRaised',
		'border'
	],
	demos: [
		{ file: 'field', title: 'Field' },
		{ file: 'swatch', title: 'Swatch' }
	]
} satisfies About;
