import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'List search',
	group: 'Components',
	summary: 'Finds a row in the list below it.',
	source: '@openpost/web/lib/components/list-search.svelte',
	recipes: ['input'],
	colors: ['field', 'fieldInk', 'fieldBorder', 'fieldHover', 'fieldFocus', 'focus', 'mutedInk'],
	demos: [
		{ file: 'filter', title: 'As you type' },
		{
			file: 'submit',
			title: 'On Enter',
			note: 'For searches that ask the server.'
		}
	]
} satisfies About;
