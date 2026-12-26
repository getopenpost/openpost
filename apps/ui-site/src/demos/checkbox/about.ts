import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Checkbox',
	group: 'Components',
	summary: 'Picks items from a list or agrees to something. Use a switch for a setting.',
	source: '@openpost/ui/components/checkbox',
	recipes: ['checkbox'],
	colors: ['brand', 'brandInk', 'field', 'fieldBorder', 'actionFocal', 'focus'],
	demos: [
		{
			file: 'accounts',
			title: 'Pick items',
			note: 'The first box is mixed while only some are picked.'
		},
		{ file: 'agreement', title: 'Agree' },
		{ file: 'disabled', title: 'Disabled' }
	]
} satisfies About;
