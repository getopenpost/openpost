import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Data table',
	group: 'Components',
	summary: 'A table people sort, filter or page through.',
	source: '@openpost/ui/components/data-table',
	recipes: ['table', 'button'],
	colors: ['ink', 'mutedInk', 'border', 'surfaceSunken', 'actionQuiet'],
	demos: [{ file: 'sortable', title: 'Sortable' }]
} satisfies About;
