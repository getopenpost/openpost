import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Inline notice',
	group: 'Components',
	summary: 'News that belongs to one place on the page, with the way out beside it.',
	source: '@openpost/web/lib/components/inline-notice.svelte',
	recipes: ['button'],
	colors: [
		'info',
		'infoInk',
		'success',
		'successInk',
		'warning',
		'warningInk',
		'actionDestructive',
		'actionDestructiveInk'
	],
	demos: [
		{ file: 'tones', title: 'Tones', wide: true },
		{
			file: 'retry',
			title: 'With a way out',
			note: 'Say what happened, then offer the fix.',
			wide: true
		},
		{
			file: 'compact',
			title: 'Compact',
			note: 'For panels and popovers. Write a description and it goes away.'
		}
	]
} satisfies About;
