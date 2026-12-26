import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Command',
	group: 'Components',
	summary: 'Finds and runs anything by typing.',
	source: '@openpost/ui/components/command',
	recipes: ['dialog'],
	colors: ['surfaceRaised', 'ink', 'mutedInk', 'border', 'actionFocal'],
	demos: [
		{ file: 'palette', title: 'Palette' },
		{ file: 'dialog', title: 'In a dialog' }
	]
} satisfies About;
