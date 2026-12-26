import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Toast',
	group: 'Components',
	summary: 'Reports what happened when the screen does not show it, or carries the way back.',
	source: '@openpost/ui/components/sonner',
	recipes: ['toast'],
	colors: ['surfaceRaised', 'ink', 'border', 'success', 'danger', 'warning', 'info'],
	demos: [
		{ file: 'undo', title: 'With Undo' },
		{ file: 'tones', title: 'Tones', note: 'Errors and warnings stay until someone closes them.' }
	]
} satisfies About;
