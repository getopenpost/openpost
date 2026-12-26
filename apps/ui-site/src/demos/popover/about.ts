import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Popover',
	group: 'Components',
	summary:
		'One or two fields that belong to the control that opened them. Never a footer full of buttons.',
	source: '@openpost/ui/components/popover',
	recipes: ['popover'],
	colors: ['surfaceRaised', 'ink', 'border'],
	demos: [
		{ file: 'link', title: 'One field' },
		{ file: 'filter', title: 'A choice' }
	]
} satisfies About;
