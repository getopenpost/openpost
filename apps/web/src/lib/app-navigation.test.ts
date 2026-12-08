import { describe, expect, it } from 'vitest';
import {
	confinedClientRedirect,
	isConfinedClient,
	isNavigationItemAvailable,
	primaryNavigation
} from './app-navigation.ts';

const admin = {
	role: 'admin',
	can_approve: false,
	can_edit: true,
	review_only_access: false
};
const editor = {
	role: 'editor',
	can_approve: false,
	can_edit: true,
	review_only_access: false
};
const viewer = {
	role: 'viewer',
	can_approve: false,
	can_edit: false,
	review_only_access: false
};
const client = {
	role: 'client',
	can_approve: true,
	can_edit: false,
	review_only_access: false
};
const confinedClient = { ...client, review_only_access: true };

function availableIDs(workspace: typeof admin) {
	return primaryNavigation
		.filter((item) => isNavigationItemAvailable(item, workspace))
		.map((item) => item.id);
}

const everythingButReview = [
	'new',
	'publications',
	'communications',
	'analytics',
	'ideate',
	'studio',
	'media',
	'workflows',
	'accounts',
	'settings'
];

describe('review-only client access', () => {
	it('confines only a client whose workspace turned it on', () => {
		expect(isConfinedClient(confinedClient)).toBe(true);
		for (const workspace of [admin, editor, viewer, client, null, undefined]) {
			expect(isConfinedClient(workspace)).toBe(false);
		}
	});

	it('shows a confined client only Posts and Review', () => {
		expect(availableIDs(confinedClient)).toEqual(['publications', 'review']);
	});

	it('leaves navigation unchanged for everyone else', () => {
		expect(availableIDs(admin)).toEqual(everythingButReview);
		expect(availableIDs(editor)).toEqual(everythingButReview);
		expect(availableIDs(viewer)).toEqual(everythingButReview);
		expect(availableIDs(client)).toEqual([
			'new',
			'publications',
			'review',
			...everythingButReview.slice(2)
		]);
	});

	it('keeps a confined client on review, posts, notifications and personal settings', () => {
		for (const [path, tab] of [
			['/review', null],
			['/publications', null],
			['/publications/post-1', null],
			['/inbox/notifications', null],
			['/settings', 'profile'],
			['/settings', 'account'],
			['/settings', 'preferences'],
			['/settings', 'notifications'],
			['/settings', 'security'],
			['/login', null],
			['/invite', null],
			['/legal-acceptance', null],
			['/u/someone', null]
		] as const) {
			expect(confinedClientRedirect(confinedClient, path, tab), path).toBeNull();
		}
	});

	it('sends a confined client from every other workspace route to review', () => {
		for (const [path, tab] of [
			['/', null],
			['/calendar', null],
			['/inbox/engagement', null],
			['/inbox/messages', null],
			['/grow', null],
			['/analytics', null],
			['/ideate', null],
			['/studio', null],
			['/image-editor/abc', null],
			['/video-editor', null],
			['/templates', null],
			['/media', null],
			['/workflows', null],
			['/workflows/reposts', null],
			['/accounts', null],
			['/draft-import', null],
			['/settings', null],
			['/settings', 'general'],
			['/settings', 'members'],
			['/settings', 'developer'],
			['/settings', 'plan']
		] as const) {
			expect(confinedClientRedirect(confinedClient, path, tab), `${path} ${tab}`).toBe('/review');
		}
	});

	it('never redirects anyone else', () => {
		for (const workspace of [admin, editor, viewer, client]) {
			expect(confinedClientRedirect(workspace, '/media', null)).toBeNull();
			expect(confinedClientRedirect(workspace, '/settings', 'general')).toBeNull();
		}
	});
});
