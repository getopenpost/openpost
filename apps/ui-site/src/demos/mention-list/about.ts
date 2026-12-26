import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Mention list',
	group: 'Publishing',
	summary: 'The people a mention can name. The post editor opens it.',
	source: '@openpost/ui/components/mention-list.svelte',
	colors: ['surfaceRaised', 'ink', 'mutedInk', 'border', 'selection'],
	demos: [{ file: 'results', title: 'Results' }]
} satisfies About;
