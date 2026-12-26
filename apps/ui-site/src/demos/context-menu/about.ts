import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Context menu',
	group: 'Overlays',
	summary: 'The same actions as the “…” button, on right-click or a long press.',
	source: '@openpost/ui/components/context-menu',
	colors: ['surfaceRaised', 'ink', 'border', 'selection', 'selectionInk', 'danger'],
	demos: [{ file: 'media', title: 'On a file' }]
} satisfies About;
