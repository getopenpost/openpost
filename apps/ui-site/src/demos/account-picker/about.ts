import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Account picker',
	group: 'Publishing',
	summary: 'Choose where something goes. A search field appears from eight accounts up.',
	source: '@openpost/web/lib/components/account-picker/list.svelte',
	recipes: ['checkbox', 'input'],
	colors: ['ink', 'mutedInk', 'actionPrimary', 'field', 'fieldBorder', 'danger'],
	demos: [
		{ file: 'destinations', title: 'Post to', wide: true },
		{ file: 'search', title: 'Many accounts', note: 'Try “book”.' }
	]
} satisfies About;
