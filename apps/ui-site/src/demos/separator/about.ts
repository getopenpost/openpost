import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Separator',
	group: 'Components',
	summary: 'A hairline between groups. Try space first.',
	source: '@openpost/ui/components/separator',
	colors: ['border'],
	demos: [{ file: 'details', title: 'Both directions' }]
} satisfies About;
