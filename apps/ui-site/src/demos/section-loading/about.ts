import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Section loading',
	group: 'Components',
	summary: 'Holds the place of a small section. A quick load shows nothing at all.',
	source: '@openpost/web/lib/components/section-loading.svelte',
	recipes: ['loadingState', 'decoration'],
	colors: ['surfaceSunken', 'ink'],
	demos: [
		{
			file: 'reload',
			title: 'Quick and slow',
			note: 'The rows stand in only when the wait is long enough to notice.',
			wide: true
		}
	]
} satisfies About;
