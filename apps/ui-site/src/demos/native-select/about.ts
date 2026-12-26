import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Native select',
	group: 'Components',
	summary: 'A select drawn by the browser, for plain lists and phones.',
	source: '@openpost/ui/components/native-select',
	recipes: ['select'],
	colors: ['field', 'fieldInk', 'fieldBorder', 'fieldHover', 'fieldFocus', 'focus'],
	demos: [{ file: 'week-start', title: 'With a label' }]
} satisfies About;
