import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Avatar',
	group: 'Components',
	summary: 'A person or an account. Initials stand in for a missing picture.',
	source: '@openpost/ui/components/avatar',
	colors: ['surfaceSunken', 'mutedInk', 'border', 'actionFocal'],
	demos: [
		{ file: 'team', title: 'Group' },
		{ file: 'account', title: 'With a badge' },
		{ file: 'sizes', title: 'Sizes' }
	]
} satisfies About;
