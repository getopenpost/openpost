import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Slider',
	group: 'Components',
	summary: 'A value people set by feel. Show the number when it matters.',
	source: '@openpost/ui/components/slider',
	colors: ['actionFocal', 'surfaceSunken', 'canvas', 'focus'],
	demos: [
		{ file: 'volume', title: 'Percentage' },
		{ file: 'steps', title: 'Steps' },
		{ file: 'disabled', title: 'Disabled' }
	]
} satisfies About;
