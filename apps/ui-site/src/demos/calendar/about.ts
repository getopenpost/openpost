import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Calendar',
	group: 'Components',
	summary: 'Picks a day.',
	source: '@openpost/ui/components/calendar',
	recipes: ['button'],
	colors: [
		'actionFocal',
		'actionFocalInk',
		'actionQuietHover',
		'surfaceSunken',
		'mutedInk',
		'canvas'
	],
	demos: [
		{ file: 'day', title: 'One day' },
		{ file: 'planned', title: 'Marked days', note: 'Draw your own day to show what is on it.' },
		{ file: 'several', title: 'Several days' }
	]
} satisfies About;
