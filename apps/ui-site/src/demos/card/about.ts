import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Card',
	group: 'Components',
	summary: 'Holds one thing that stands on its own. Lists use hairlines, not cards.',
	source: '@openpost/ui/components/card',
	recipes: ['card'],
	colors: ['surface', 'ink', 'mutedInk', 'border'],
	demos: [
		{ file: 'plan', title: 'Summary' },
		{ file: 'small', title: 'Small' }
	]
} satisfies About;
