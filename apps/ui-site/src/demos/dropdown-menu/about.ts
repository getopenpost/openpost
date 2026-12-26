import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Dropdown menu',
	group: 'Components',
	summary: 'Actions for one thing, behind its button.',
	source: '@openpost/ui/components/dropdown-menu',
	colors: ['surfaceRaised', 'ink', 'border', 'selection', 'selectionInk', 'danger'],
	demos: [
		{ file: 'post', title: 'Actions' },
		{ file: 'choices', title: 'Choices' },
		{
			file: 'submenu',
			title: 'Submenu and disabled item',
			note: 'A disabled item says why when you point at it.'
		}
	]
} satisfies About;
