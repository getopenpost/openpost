import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Post editor',
	group: 'Publishing',
	summary: 'Where a post is written. It keeps plain text and adds mentions.',
	source: '@openpost/ui/components/post-editor',
	colors: ['ink', 'mutedInk', 'caret', 'link', 'selection'],
	demos: [
		{ file: 'draft', title: 'Draft' },
		{ file: 'mentions', title: 'Mentions', note: 'Type @ti to find a printer.' },
		{ file: 'links', title: 'Highlighted links' }
	]
} satisfies About;
