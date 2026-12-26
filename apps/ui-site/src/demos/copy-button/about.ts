import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Copy button',
	group: 'Components',
	summary: 'Copies one piece of text and says so on the button.',
	source: '@openpost/web/lib/components/copy-button.svelte',
	recipes: ['button'],
	colors: [
		'actionOrdinary',
		'actionOrdinaryInk',
		'actionOrdinaryBorder',
		'actionQuiet',
		'actionQuietHover'
	],
	demos: [
		{ file: 'link', title: 'Copy a link' },
		{
			file: 'compact',
			title: 'Icon only',
			note: 'For tight rows. The label is still read aloud.'
		}
	]
} satisfies About;
