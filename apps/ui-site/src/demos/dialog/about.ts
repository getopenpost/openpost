import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Dialog',
	group: 'Components',
	summary:
		'One question, or up to about three fields. It never scrolls; a longer form goes in a panel.',
	source: '@openpost/ui/components/dialog',
	recipes: ['dialog', 'button'],
	colors: ['canvas', 'ink', 'mutedInk', 'border', 'actionDestructive', 'danger', 'actionFocal'],
	demos: [
		{
			file: 'delete-post',
			title: 'Delete a post',
			note: 'Name the thing and say what happens. The mark opens while Delete has attention.'
		},
		{ file: 'rename', title: 'Rename', note: 'A dialog with one answer sets it large.' },
		{
			file: 'connect',
			title: 'Connect an account',
			note: 'The stage draws what the form says and never adds a fact.'
		},
		{ file: 'spread', title: 'Schedule drafts', note: 'The stage redraws as the choice changes.' },
		{
			file: 'text-card',
			title: 'Preview beside controls',
			note: 'The wide size is for tasks with a preview or a picker.'
		}
	]
} satisfies About;
