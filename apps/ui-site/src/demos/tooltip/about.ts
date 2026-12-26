import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Tooltip',
	group: 'Components',
	summary: 'Names a specialist tool or says why something is disabled. Familiar icons need none.',
	source: '@openpost/ui/components/tooltip',
	colors: ['ink', 'canvas'],
	demos: [
		{ file: 'tool', title: 'Specialist tools' },
		{ file: 'disabled', title: 'Why it is disabled' }
	]
} satisfies About;
