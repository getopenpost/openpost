import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Select',
	group: 'Components',
	summary: 'Pick from a short, known list.',
	source: '@openpost/ui/components/select',
	recipes: ['select'],
	colors: [
		'field',
		'fieldInk',
		'fieldBorder',
		'fieldHover',
		'fieldFocus',
		'focus',
		'surfaceRaised',
		'selection'
	],
	demos: [
		{ file: 'time', title: 'One choice' },
		{ file: 'groups', title: 'Groups' },
		{ file: 'multiple', title: 'Several choices' }
	]
} satisfies About;
