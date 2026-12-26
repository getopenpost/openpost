import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Input',
	group: 'Components',
	summary: 'One line of text. Always give it a label.',
	source: '@openpost/ui/components/input',
	recipes: ['input'],
	colors: ['field', 'fieldInk', 'fieldBorder', 'fieldHover', 'fieldFocus', 'focus', 'danger'],
	demos: [
		{ file: 'field', title: 'With a label' },
		{ file: 'error', title: 'Error', note: 'Say what to fix, under the field.' },
		{ file: 'states', title: 'Placeholder, disabled and file' }
	]
} satisfies About;
