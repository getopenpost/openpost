import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Button',
	group: 'Components',
	summary: 'Starts something. A screen has one filled button; the rest are outline or quiet.',
	source: '@openpost/ui/components/button',
	recipes: ['button', 'decoration'],
	colors: [
		'actionPrimary',
		'actionPrimaryInk',
		'actionOrdinary',
		'actionOrdinaryBorder',
		'actionQuiet',
		'actionDestructive',
		'actionFocal',
		'disabled'
	],
	demos: [
		{ file: 'intents', title: 'Intents' },
		{ file: 'focal', title: 'Focal', note: 'For the one action the whole app is about.' },
		{ file: 'icons', title: 'With icons' },
		{ file: 'sizes', title: 'Sizes' },
		{
			file: 'loading',
			title: 'Loading and disabled',
			note: 'Keep the label while it works, so the button does not change size.'
		},
		{ file: 'link', title: 'Links' }
	]
} satisfies About;
