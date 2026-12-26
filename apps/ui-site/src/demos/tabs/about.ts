import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Tabs',
	group: 'Navigation',
	summary: 'Switches between peer views of one page. The theme decides how they look.',
	source: '@openpost/ui/components/tabs',
	recipes: ['tabs'],
	colors: ['ink', 'mutedInk', 'navigationHover', 'surface', 'border'],
	demos: [
		{ file: 'peers', title: 'Views' },
		{ file: 'icons', title: 'With icons and disabled' }
	]
} satisfies About;
