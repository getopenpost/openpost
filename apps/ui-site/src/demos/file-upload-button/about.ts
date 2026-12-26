import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'File upload button',
	group: 'Components',
	summary: 'Opens the file chooser and hands over one file.',
	source: '@openpost/web/lib/components/file-upload-button.svelte',
	recipes: ['button'],
	colors: ['actionOrdinary', 'actionOrdinaryInk', 'actionOrdinaryBorder'],
	demos: [
		{
			file: 'choose',
			title: 'Choose a file',
			note: 'The file stays on your device.'
		},
		{ file: 'busy', title: 'Busy and disabled' }
	]
} satisfies About;
