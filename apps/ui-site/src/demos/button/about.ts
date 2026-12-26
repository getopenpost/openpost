import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Button',
	group: 'Actions',
	summary: 'Starts something. A screen has one filled button; the rest are outline or quiet.',
	source: '@openpost/ui/components/button',
	recipes: ['button'],
	colors: ['actionFocal', 'actionPrimary', 'actionOrdinary', 'actionQuiet', 'actionDestructive'],
	demos: [
		{ file: 'intents', title: 'Intents' },
		{ file: 'sizes', title: 'Sizes' }
	]
} satisfies About;
