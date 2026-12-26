import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Disclosure',
	group: 'Components',
	summary: 'Hides what few people need behind one line.',
	source: '@openpost/web/lib/components/disclosure.svelte',
	colors: ['ink', 'mutedInk', 'border', 'focus'],
	demos: [
		{ file: 'options', title: 'More options' },
		{
			file: 'boxed',
			title: 'In a box',
			note: 'With an icon, and a status at the end.'
		}
	]
} satisfies About;
