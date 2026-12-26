import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Platform icon',
	group: 'Publishing',
	summary: 'Each network’s own mark. One-color marks take the color of the text around them.',
	source: '@openpost/web/lib/components/platform-icon.svelte',
	colors: ['ink', 'mutedInk'],
	demos: [
		{ file: 'all', title: 'Networks', wide: true },
		{
			file: 'sizes',
			title: 'Size and color',
			note: 'The class sets the size. The text around it sets the color.'
		},
		{ file: 'youtube', title: 'YouTube', note: 'Its mark has a set size and links to YouTube.' }
	]
} satisfies About;
