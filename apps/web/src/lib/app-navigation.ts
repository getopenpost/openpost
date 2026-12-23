import type { ReadonlyURL } from '$app/state';
import type { LandingPreference } from '#lib/stores/sidebar-preferences.svelte.ts';

export type PrimaryNavigationItem = {
	id:
		| 'new'
		| 'today'
		| 'publications'
		| 'review'
		| 'communications'
		| 'analytics'
		| 'links'
		| 'ideate'
		| 'studio'
		| 'media'
		| 'workflows'
		| 'accounts'
		| 'settings';
	label: string;
	href: string;
	family: AppRouteFamily;
	mobile: boolean;
};

export type AppRouteFamily =
	| 'ideate'
	| 'root'
	| 'today'
	| 'search'
	| 'publications'
	| 'review'
	| 'communications'
	| 'growth'
	| 'analytics'
	| 'links'
	| 'media'
	| 'studio'
	| 'workflows'
	| 'accounts'
	| 'settings'
	| 'local-editors';

const appRouteFamilies = {
	root: ['/'],
	today: ['/today'],
	search: ['/search'],
	publications: ['/publications', '/calendar'],
	review: ['/review'],
	communications: ['/inbox', '/grow'],
	growth: ['/grow'],
	ideate: ['/ideate'],
	workflows: ['/workflows'],
	analytics: ['/analytics'],
	links: ['/analytics/links'],
	media: ['/media'],
	studio: [
		'/studio',
		'/image-editor',
		'/video-editor',
		'/quick-cut',
		'/record',
		'/templates',
		'/prompts',
		'/voice-profiles'
	],
	accounts: ['/accounts'],
	settings: ['/settings'],
	'local-editors': ['/video-editor', '/quick-cut', '/record']
} satisfies Record<AppRouteFamily, readonly string[]>;

export const primaryNavigation: PrimaryNavigationItem[] = [
	{ id: 'new', label: 'New post', href: '/', family: 'root', mobile: true },
	{ id: 'today', label: 'Today', href: '/today', family: 'today', mobile: true },
	{
		id: 'publications',
		label: 'Posts',
		href: '/publications',
		family: 'publications',
		mobile: true
	},
	{
		id: 'review',
		label: 'Review',
		href: '/review',
		family: 'review',
		mobile: true
	},
	{
		id: 'communications',
		label: 'Inbox',
		href: '/inbox/engagement',
		family: 'communications',
		mobile: true
	},
	{
		id: 'analytics',
		label: 'Analytics',
		href: '/analytics',
		family: 'analytics',
		mobile: false
	},
	{
		id: 'links',
		label: 'Links',
		href: '/analytics/links',
		family: 'links',
		mobile: false
	},
	{
		id: 'ideate',
		label: 'Create',
		href: '/ideate',
		family: 'ideate',
		mobile: false
	},
	{
		id: 'studio',
		label: 'Studio',
		href: '/studio',
		family: 'studio',
		mobile: false
	},
	{
		id: 'media',
		label: 'Media',
		href: '/media',
		family: 'media',
		mobile: false
	},
	{
		id: 'workflows',
		label: 'Automations',
		href: '/workflows',
		family: 'workflows',
		mobile: false
	},
	{
		id: 'accounts',
		label: 'Accounts',
		href: '/accounts',
		family: 'accounts',
		mobile: false
	},
	{
		id: 'settings',
		label: 'Settings',
		href: '/settings',
		family: 'settings',
		mobile: false
	}
];

// What a founder opens every day comes first; the rest is visited for a reason.
const dailyNavigationIds = ['today', 'publications', 'review', 'communications', 'ideate'] as const;
const otherNavigationIds = ['analytics', 'links', 'studio', 'media', 'workflows'] as const;
const mobileNavigationOrder = ['today', 'publications', 'new', 'communications'] as const;

function navigationItems(ids: readonly PrimaryNavigationItem['id'][]) {
	return ids.map((id) => primaryNavigation.find((item) => item.id === id)!);
}

export const dailyNavigation = navigationItems(dailyNavigationIds);
export const otherNavigation = navigationItems(otherNavigationIds);
export const mobileNavigation = navigationItems(mobileNavigationOrder);

/**
 * Whether a link click belongs to the browser (new tab, new window, download)
 * rather than to in-app navigation side effects.
 */
export function isBrowserHandledClick(event: MouseEvent): boolean {
	return (
		event.defaultPrevented ||
		event.button !== 0 ||
		event.metaKey ||
		event.ctrlKey ||
		event.shiftKey ||
		event.altKey
	);
}

/** Members who decide client reviews in this Workspace see the Review destination. */
export function canReviewInWorkspace(
	workspace: { role: string; can_approve: boolean } | null | undefined
) {
	return Boolean(workspace?.can_approve && workspace.role === 'approver');
}

type NavigationWorkspace =
	| { role: string; can_approve: boolean; review_only_access?: boolean; plan_required?: boolean }
	| null
	| undefined;

/**
 * An Approver in a Workspace with review-only approver access. The server answers
 * them only for review, their visible posts, notifications and settings reads,
 * so every shell surface reads this one capability instead of checking roles.
 */
export function isConfinedApprover(workspace: NavigationWorkspace): boolean {
	return Boolean(workspace?.review_only_access);
}

const confinedApproverNavigationIds: readonly PrimaryNavigationItem['id'][] = [
	'publications',
	'review'
];

/** Whether a primary destination works for the current member of this Workspace. */
export function isNavigationItemAvailable(
	item: PrimaryNavigationItem,
	workspace: NavigationWorkspace
): boolean {
	if (isConfinedApprover(workspace)) return confinedApproverNavigationIds.includes(item.id);
	return item.id !== 'review' || canReviewInWorkspace(workspace);
}

const confinedApproverSettingsTabs = [
	'profile',
	'account',
	'preferences',
	'notifications',
	'security'
];

/**
 * A hosted Workspace opens once its organization has a plan. Until then its people reach
 * checkout, and the settings they need to look after or delete what is theirs.
 */
export function isPlanRequired(workspace: NavigationWorkspace): boolean {
	return Boolean(workspace?.plan_required);
}

const planlessSettingsTabs = ['profile', 'preferences', 'security', 'general', 'plan', 'ownership'];

/** Whether a Settings destination works for the current member of this Workspace. */
export function isSettingsTabAvailable(workspace: NavigationWorkspace, tab: string): boolean {
	if (isPlanRequired(workspace) && !planlessSettingsTabs.includes(tab)) return false;
	return !isConfinedApprover(workspace) || confinedApproverSettingsTabs.includes(tab);
}

const confinedApproverBlockedRoutes = [
	'/draft-import',
	'/inbox/engagement',
	'/inbox/messages',
	'/inbox/regulars'
];

/**
 * Where a confined client goes instead of a workspace route they cannot use,
 * or null when the route works for them (or is not a workspace route).
 */
export function confinedApproverRedirect(
	workspace: NavigationWorkspace,
	pathname: string,
	settingsTab: string | null
): '/review' | null {
	if (!isConfinedApprover(workspace)) return null;
	if (pathname === '/calendar' || pathname.startsWith('/calendar/')) return '/review';
	if (isAppRouteInFamily(pathname, 'settings')) {
		return settingsTab && isSettingsTabAvailable(workspace, settingsTab) ? null : '/review';
	}
	const allowed = primaryNavigation.some(
		(item) =>
			confinedApproverNavigationIds.includes(item.id) && isAppRouteInFamily(pathname, item.family)
	);
	if (allowed) return null;
	// SAFETY: appRouteFamilies is a literal declared in this module, so its own keys are exactly
	// the AppRouteFamily union.
	const blocked =
		confinedApproverBlockedRoutes.some(
			(route) => pathname === route || pathname.startsWith(`${route}/`)
		) ||
		(Object.keys(appRouteFamilies) as AppRouteFamily[]).some(
			(family) => family !== 'communications' && isAppRouteInFamily(pathname, family)
		);
	return blocked ? '/review' : null;
}

/** Where opening the app lands when the composer is not wanted, or not open to this member. */
export function appEntryPath(
	workspace: { role: string } | null | undefined,
	landing: LandingPreference
): '/review' | '/publications' | '/today' {
	if (workspace?.role === 'approver') return '/review';
	return landing === 'posts' ? '/publications' : '/today';
}

export function isNavigationItemActive(item: PrimaryNavigationItem, pathname: string): boolean {
	// Links owns its nested routes even though older bookmarks live under Analytics.
	if (item.family === 'analytics' && isAppRouteInFamily(pathname, 'links')) return false;
	return isAppRouteInFamily(pathname, item.family);
}

export function isAppRouteInFamily(pathname: string, family: AppRouteFamily): boolean {
	return appRouteFamilies[family].some((path) =>
		path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`)
	);
}

function isLocalEditorRoute(pathname: string): boolean {
	return isAppRouteInFamily(pathname, 'local-editors');
}

export function isEditorRoute(pathname: string): boolean {
	return (
		isLocalEditorRoute(pathname) ||
		pathname === '/image-editor' ||
		pathname.startsWith('/image-editor/')
	);
}

export function isMoreNavigationRoute(
	pathname: string,
	items: readonly PrimaryNavigationItem[] = mobileNavigation
): boolean {
	return !items.some((item) => isNavigationItemActive(item, pathname));
}

export function isOrganizationOwnershipSettingsRoute(url: ReadonlyURL): boolean {
	return (
		url.pathname === '/settings' &&
		(url.searchParams.get('tab') === 'ownership' || url.hash === '#ownership')
	);
}
