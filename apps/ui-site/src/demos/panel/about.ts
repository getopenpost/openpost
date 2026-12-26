import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Panel',
	group: 'Components',
	summary: 'Creates or edits one thing from a list, or holds a form with four or more fields.',
	source: '@openpost/ui/components/panel',
	recipes: ['dialog'],
	colors: ['canvas', 'ink', 'mutedInk', 'border'],
	demos: [
		{
			file: 'new-link',
			title: 'Form',
			note: 'The body scrolls and the footer stays. On phones it is a drawer.'
		},
		{ file: 'post', title: 'Details', note: 'The header takes quiet actions beside Close.' }
	]
} satisfies About;
