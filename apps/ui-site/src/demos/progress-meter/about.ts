import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Progress meter',
	group: 'Components',
	summary: 'How far along something is. Put the words beside it.',
	source: '@openpost/web/lib/components/progress-meter.svelte',
	colors: ['actionPrimary', 'surfaceSunken'],
	demos: [
		{ file: 'upload', title: 'Upload' },
		{
			file: 'unknown',
			title: 'Unknown length',
			note: 'Leave the fraction empty until there is one.'
		}
	]
} satisfies About;
