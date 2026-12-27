import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Select',
	group: 'Components',
	summary: 'Choose from a list or search by typing.',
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
		{ file: 'search', title: 'Search and filter' },
		{ file: 'groups', title: 'Groups' },
		{ file: 'multiple', title: 'Several choices' }
	]
} satisfies About;
