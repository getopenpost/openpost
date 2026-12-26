import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Collapsible',
	group: 'Components',
	summary: 'Hides details until someone asks for them.',
	source: '@openpost/ui/components/collapsible',
	colors: ['actionQuiet', 'actionQuietHover'],
	demos: [{ file: 'details', title: 'Details' }]
} satisfies About;
