import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Textarea',
	group: 'Components',
	summary: 'Text that may run over one line.',
	source: '@openpost/ui/components/textarea',
	recipes: ['input'],
	colors: ['field', 'fieldInk', 'fieldBorder', 'fieldHover', 'fieldFocus', 'focus', 'danger'],
	demos: [
		{ file: 'note', title: 'With a label' },
		{ file: 'limit', title: 'Limit', note: 'Show the count and let people finish typing.' }
	]
} satisfies About;
