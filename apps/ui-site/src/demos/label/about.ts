import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Label',
	group: 'Components',
	summary: 'Names a control. Pressing it focuses or toggles the control.',
	source: '@openpost/ui/components/label',
	colors: ['ink', 'mutedInk'],
	demos: [
		{ file: 'field', title: 'Above a field' },
		{ file: 'choice', title: 'Around a choice' }
	]
} satisfies About;
