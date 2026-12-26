import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Tag input',
	group: 'Components',
	summary: 'Several short words in one field. Enter or a comma adds one.',
	source: '@openpost/web/lib/components/tag-input.svelte',
	colors: [
		'field',
		'fieldInk',
		'fieldBorder',
		'fieldHover',
		'fieldFocus',
		'focus',
		'actionPrimary',
		'danger'
	],
	demos: [
		{
			file: 'tags',
			title: 'Tags',
			note: 'Press backspace twice to remove the last one.'
		}
	]
} satisfies About;
