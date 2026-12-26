import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Setting row',
	group: 'Components',
	summary: 'One setting on a line: its name first, its control at the end.',
	source: '@openpost/web/lib/components/setting-row.svelte',
	recipes: ['switch', 'input', 'select'],
	colors: ['ink', 'mutedInk', 'border', 'actionPrimary', 'danger'],
	demos: [
		{
			file: 'group',
			title: 'A group',
			note: 'Switches and rows share one group.',
			wide: true
		},
		{ file: 'error', title: 'Error', wide: true }
	]
} satisfies About;
