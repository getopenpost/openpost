import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Switch',
	group: 'Components',
	summary: 'A setting that is on or off, saved as it flips. The words come first.',
	source: '@openpost/ui/components/switch',
	recipes: ['switch'],
	colors: ['brand', 'brandInk', 'field', 'fieldBorder', 'mutedInk', 'actionFocal', 'focus'],
	demos: [
		{ file: 'settings', title: 'Settings' },
		{ file: 'states', title: 'States' }
	]
} satisfies About;
