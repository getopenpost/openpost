import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Confirm dialog',
	group: 'Components',
	summary: 'Asks once before something is lost, and stays open if it fails.',
	source: '@openpost/web/lib/components/destructive-confirm-dialog.svelte',
	recipes: ['dialog', 'button'],
	colors: ['canvas', 'ink', 'mutedInk', 'border', 'actionDestructive', 'actionDestructiveInk'],
	demos: [
		{ file: 'delete', title: 'Delete something' },
		{
			file: 'failure',
			title: 'When it fails',
			note: 'The first try fails here. The reason appears in the dialog.'
		}
	]
} satisfies About;
