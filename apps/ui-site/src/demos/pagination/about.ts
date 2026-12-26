import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Pagination',
	group: 'Navigation',
	summary: 'Steps through a long list whose length is known.',
	source: '@openpost/ui/components/pagination',
	recipes: ['pagination', 'button'],
	colors: ['actionQuiet', 'actionQuietHover', 'actionOrdinary', 'actionOrdinaryBorder'],
	demos: [
		{ file: 'pages', title: 'A few pages' },
		{ file: 'many', title: 'Many pages' }
	]
} satisfies About;
