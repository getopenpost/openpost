import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Sheet',
	group: 'Components',
	summary:
		'A pane that is part of the screen, such as filters or editor tools. Not for forms with a save button.',
	source: '@openpost/ui/components/sheet',
	colors: ['canvas', 'ink', 'border', 'mutedInk'],
	demos: [
		{ file: 'filters', title: 'Filters' },
		{ file: 'bottom', title: 'From the bottom', note: 'Drag it down to close it.' }
	]
} satisfies About;
