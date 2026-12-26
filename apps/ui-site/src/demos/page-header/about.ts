import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Page header',
	group: 'Components',
	summary: 'The page’s name and what people can do there. One solid button at most.',
	source: '@openpost/web/lib/components/page-header.svelte',
	recipes: ['button', 'tabs'],
	colors: ['ink', 'mutedInk', 'actionPrimary', 'actionOrdinary', 'actionOrdinaryBorder'],
	demos: [
		{ file: 'campaigns', title: 'Title and action', wide: true },
		{
			file: 'views',
			title: 'With views',
			note: 'The switch stays beside the title, so it holds its place.',
			wide: true
		}
	]
} satisfies About;
