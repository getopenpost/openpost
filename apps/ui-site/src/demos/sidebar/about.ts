import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Sidebar',
	group: 'Navigation',
	summary: 'The app’s main navigation. The most used pages come first.',
	source: '@openpost/ui/components/sidebar',
	recipes: ['navigation'],
	colors: [
		'sidebar',
		'sidebarInk',
		'sidebarBorder',
		'navigationActive',
		'navigationActiveInk',
		'navigationHover'
	],
	demos: [
		{ file: 'workspace', title: 'Pages' },
		{ file: 'nested', title: 'Nested pages' },
		{ file: 'loading', title: 'Loading' }
	]
} satisfies About;
