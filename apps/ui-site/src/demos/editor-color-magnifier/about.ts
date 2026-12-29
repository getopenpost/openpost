import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Color magnifier',
	group: 'Components',
	summary: 'Shows the pixels around the point you sample in an image.',
	source: '@openpost/ui/components/editor-color-magnifier',
	colors: ['surfaceRaised', 'ink', 'border'],
	demos: [
		{
			file: 'sample',
			title: 'Sample a color',
			note: 'Select the photo, then move the pointer or use the arrow keys. Escape closes the magnifier.'
		}
	]
} satisfies About;
