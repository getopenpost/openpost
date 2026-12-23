import { describe, expect, it } from 'vitest';
import {
	appEntryPath,
	confinedApproverRedirect,
	isConfinedApprover,
	isMoreNavigationRoute,
	isNavigationItemActive,
	isNavigationItemAvailable,
	otherNavigation,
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
const approver = {
	role: 'approver',
	can_approve: true,
	can_edit: false,
	review_only_access: false
};
const confinedApprover = { ...approver, review_only_access: true };

function availableIDs(workspace: typeof admin) {
	return primaryNavigation
		.filter((item) => isNavigationItemAvailable(item, workspace))
		.map((item) => item.id);
}

const everythingButReview = [
	'new',
	'today',
	'publications',
	'communications',
	'analytics',
	'links',
	'ideate',
	'studio',
	'media',
	'workflows',
	'accounts',
	'settings'
];

describe('where the app opens', () => {
	it('opens away from the composer on Today unless someone chose Posts', () => {
		expect(appEntryPath(admin, 'today')).toBe('/today');
		expect(appEntryPath(viewer, 'today')).toBe('/today');
		expect(appEntryPath(viewer, 'compose')).toBe('/today');
		expect(appEntryPath(admin, 'posts')).toBe('/publications');
	});

	it('opens on Review for someone who approves', () => {
		expect(appEntryPath(approver, 'today')).toBe('/review');
		expect(appEntryPath(approver, 'compose')).toBe('/review');
		expect(appEntryPath(confinedApprover, 'posts')).toBe('/review');
	});
});

describe('review-only approver access', () => {
	it('confines only an approver whose workspace turned it on', () => {
		expect(isConfinedApprover(confinedApprover)).toBe(true);
		for (const workspace of [admin, editor, viewer, approver, null, undefined]) {
			expect(isConfinedApprover(workspace)).toBe(false);
		}
	});

	it('shows a confined approver only Posts and Review', () => {
		expect(availableIDs(confinedApprover)).toEqual(['publications', 'review']);
	});

	it('leaves navigation unchanged for everyone else', () => {
		expect(availableIDs(admin)).toEqual(everythingButReview);
		expect(availableIDs(editor)).toEqual(everythingButReview);
		expect(availableIDs(viewer)).toEqual(everythingButReview);
		expect(availableIDs(approver)).toEqual([
			'new',
			'today',
			'publications',
			'review',
			...everythingButReview.slice(3)
		]);
	});

	it('keeps a confined approver on review, posts, notifications and personal settings', () => {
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
			expect(confinedApproverRedirect(confinedApprover, path, tab), path).toBeNull();
		}
	});

	it('sends a confined approver from every other workspace route to review', () => {
		for (const [path, tab] of [
			['/', null],
			['/today', null],
			['/calendar', null],
			['/inbox/engagement', null],
			['/inbox/messages', null],
			['/grow', null],
			['/analytics', null],
			['/analytics/links', null],
			['/analytics/links/clicks', null],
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
			expect(confinedApproverRedirect(confinedApprover, path, tab), `${path} ${tab}`).toBe(
				'/review'
			);
		}
	});

	it('never redirects anyone else', () => {
		for (const workspace of [admin, editor, viewer, approver]) {
			expect(confinedApproverRedirect(workspace, '/media', null)).toBeNull();
			expect(confinedApproverRedirect(workspace, '/settings', 'general')).toBeNull();
		}
	});
});

describe('Links destination', () => {
	function activeIDs(pathname: string) {
		return primaryNavigation
			.filter((item) => isNavigationItemActive(item, pathname))
			.map((item) => item.id);
	}

	it('sits directly below Analytics on the desktop sidebar', () => {
		const ids = otherNavigation.map((item) => item.id);
		expect(ids.indexOf('links')).toBe(ids.indexOf('analytics') + 1);
	});

	it('selects exactly one destination across analytics and link routes', () => {
		expect(activeIDs('/analytics')).toEqual(['analytics']);
		expect(activeIDs('/analytics/links')).toEqual(['links']);
		expect(activeIDs('/analytics/links/clicks')).toEqual(['links']);
		expect(activeIDs('/analytics/links/link-1')).toEqual(['links']);
		expect(activeIDs('/analytics/linksmith')).toEqual(['analytics']);
	});

	it('keeps Links in the phone More menu', () => {
		expect(isMoreNavigationRoute('/analytics/links')).toBe(true);
	});
});
