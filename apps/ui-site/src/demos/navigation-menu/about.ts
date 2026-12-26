import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Navigation menu',
	group: 'Navigation',
	summary: 'Links at the top of a public site, with room for a line about each.',
	source: '@openpost/ui/components/navigation-menu',
	recipes: ['link'],
	colors: ['surfaceRaised', 'surfaceSunken', 'ink', 'mutedInk', 'link'],
	demos: [{ file: 'site', title: 'Site header' }]
} satisfies About;
