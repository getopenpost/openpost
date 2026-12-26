import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Password field',
	group: 'Components',
	summary: 'A secret someone types, with a button to check it.',
	source: '@openpost/web/lib/components/password-field.svelte',
	recipes: ['input'],
	colors: ['field', 'fieldInk', 'fieldBorder', 'fieldHover', 'fieldFocus', 'focus', 'danger'],
	demos: [
		{ file: 'sign-in', title: 'With a label' },
		{
			file: 'error',
			title: 'Error',
			note: 'Point the field at the message that explains it.'
		}
	]
} satisfies About;
