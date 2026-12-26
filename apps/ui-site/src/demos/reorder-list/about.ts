import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Reorder list',
	group: 'Components',
	summary: 'Rows people put in order, by dragging or with the arrow keys.',
	source: '@openpost/web/lib/components/reorder-list.svelte',
	colors: ['ink', 'border', 'canvas', 'actionPrimary', 'actionQuietHover'],
	demos: [
		{
			file: 'pictures',
			title: 'Pictures',
			note: 'Drag a handle, or focus it and press Space, then the arrow keys.',
			wide: true
		}
	]
} satisfies About;
