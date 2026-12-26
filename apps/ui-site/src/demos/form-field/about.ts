import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Form field',
	group: 'Components',
	summary: 'A label, a control, a hint and an error, tied together for screen readers.',
	source: '@openpost/web/lib/components/form-field.svelte',
	recipes: ['input'],
	colors: [
		'field',
		'fieldInk',
		'fieldBorder',
		'fieldHover',
		'fieldFocus',
		'focus',
		'ink',
		'mutedInk',
		'danger'
	],
	demos: [
		{ file: 'hint', title: 'With a hint' },
		{
			file: 'error',
			title: 'Error',
			note: 'It waits until someone leaves the field.'
		}
	]
} satisfies About;
