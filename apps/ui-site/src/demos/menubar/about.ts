import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Menubar',
	group: 'Components',
	summary: 'Every command of an editor, sorted by name. Pages use buttons and menus.',
	source: '@openpost/ui/components/menubar',
	colors: [
		'surfaceRaised',
		'ink',
		'border',
		'selection',
		'selectionInk',
		'danger',
		'surfaceSunken'
	],
	demos: [{ file: 'editor', title: 'Editor' }]
} satisfies About;
