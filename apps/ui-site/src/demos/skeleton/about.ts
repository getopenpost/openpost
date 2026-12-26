import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Skeleton',
	group: 'Components',
	summary: 'Holds the shape of what is loading, so nothing moves when it arrives.',
	source: '@openpost/ui/components/skeleton',
	recipes: ['loadingState', 'decoration'],
	colors: ['surfaceSunken', 'ink'],
	demos: [
		{ file: 'rows', title: 'A list' },
		{ file: 'swap', title: 'Same size before and after' }
	]
} satisfies About;
