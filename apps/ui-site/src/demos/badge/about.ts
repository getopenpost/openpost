import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Badge',
	group: 'Components',
	summary: 'A word or two of status. Hide zero counts.',
	source: '@openpost/ui/components/badge',
	recipes: ['badge'],
	colors: [
		'surfaceSunken',
		'info',
		'infoInk',
		'success',
		'successInk',
		'warning',
		'warningInk',
		'actionDestructive'
	],
	demos: [
		{ file: 'status', title: 'Tones' },
		{ file: 'row', title: 'In a list', note: 'Mark only what needs a mark.' }
	]
} satisfies About;
