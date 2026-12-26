import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Account avatar',
	group: 'Publishing',
	summary: 'A connected account: its picture, with the network on the corner.',
	source: '@openpost/web/lib/components/social-account-avatar.svelte',
	recipes: ['decoration'],
	colors: ['surfaceSunken', 'mutedInk', 'canvas'],
	demos: [
		{ file: 'sizes', title: 'Sizes', note: 'Without a picture it shows a letter.' },
		{ file: 'identity', title: 'With its name' }
	]
} satisfies About;
