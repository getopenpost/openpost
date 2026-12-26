import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Radio group',
	group: 'Components',
	summary: 'One choice out of a few that are worth seeing together.',
	source: '@openpost/ui/components/radio-group',
	recipes: ['radio'],
	colors: ['brand', 'brandInk', 'field', 'fieldBorder', 'actionFocal', 'focus'],
	demos: [
		{ file: 'audience', title: 'Choices' },
		{ file: 'described', title: 'With details' }
	]
} satisfies About;
