import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Social post preview',
	group: 'Publishing',
	summary: 'How a post will look on each network. It keeps the network’s look, not your theme’s.',
	source: '@openpost/social-preview',
	demos: [
		{ file: 'networks', title: 'One post, seven networks' },
		{ file: 'thread', title: 'A thread' },
		{ file: 'scheme', title: 'Light or dark', note: 'The preview can differ from the page.' }
	]
} satisfies About;
