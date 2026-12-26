import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Save bar',
	group: 'Components',
	summary: 'Shows up when a settings form has changes and leaves once they are saved.',
	source: '@openpost/web/lib/components/settings-save-bar.svelte',
	recipes: ['button', 'input'],
	colors: ['surfaceRaised', 'mutedInk', 'border', 'danger', 'actionPrimary'],
	demos: [
		{
			file: 'profile',
			title: 'Save or discard',
			note: 'Clear the name to see why it cannot be saved.',
			wide: true
		}
	]
} satisfies About;
