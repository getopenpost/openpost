import type { ReadonlyURL } from '$app/state';
import { m } from '#lib/paraglide/messages.js';
import type { ThemeIconRole } from '@openpost/ui/themes/index';
import { isSettingsTabAvailable } from '#lib/app-navigation.ts';

export type SettingsDestinationGroup =
	| 'you'
	| 'workspace'
	| 'organization'
	| 'instance'
	| 'openpost';
export type SettingsLoadingVariant = 'profile' | 'cards' | 'list' | 'form';

/**
 * Who can use a destination, matching what the server refuses:
 * - everyone: any signed-in member.
 * - workspace-editor: Workspace admins and editors (`can_edit`).
 * - workspace-admin: Workspace admins.
 * - workspace-theme: Workspace admins and Organization owners and admins.
 * - organization-admin: Organization owners and admins.
 * - organization-owner: owners of any Organization. Audit and Ownership list
 *   every Organization the person owns, so the current workspace's
 *   Organization does not decide.
 * - instance-admin: instance admins.
 */
export type SettingsDestinationAccess =
	| 'everyone'
	| 'workspace-editor'
	| 'workspace-admin'
	| 'workspace-theme'
	| 'organization-admin'
	| 'organization-owner'
	| 'instance-admin';

/** The signed-in person's standing, as Settings needs it to pick destinations. */
export interface SettingsAccess {
	instanceAdmin: boolean;
	cloudOwner?: boolean;
	/** Hosted (Paddle) billing only exists on the cloud edition. */
	hostedBilling: boolean;
	/** True while the workspace list is still loading. */
	workspaceLoading: boolean;
	/** Whether the person owns any Organization, in any workspace they belong to. */
	ownsAnyOrganization: boolean;
	/** The current workspace, or null while it loads. */
	workspace:
		| {
				role: string;
				can_edit: boolean;
				can_approve: boolean;
				review_only_access?: boolean;
				organization_role: 'owner' | 'admin' | 'member';
		  }
		| null
		| undefined;
}

interface SettingsDestinationDefinition {
	id: string;
	group: SettingsDestinationGroup;
	label: () => string;
	loadingVariant: SettingsLoadingVariant;
	access: SettingsDestinationAccess;
	aliases?: readonly string[];
	wide?: boolean;
	/** Only the hosted edition offers this destination. */
	hostedOnly?: boolean;
	/**
	 * The destination lives elsewhere now. It never renders inside Settings;
	 * `settingsTabRedirect` sends visitors to its current home.
	 */
	moved?: boolean;
}

function ownerPage<const ID extends string>(id: ID, label: () => string) {
	return {
		id,
		label,
		group: 'openpost',
		loadingVariant: 'list',
		access: 'instance-admin',
		hostedOnly: true,
		wide: true
	} as const;
}

const ownerPages = [
	ownerPage('owner', m.common_today),
	ownerPage('owner-customers', m.owner_customers),
	ownerPage('owner-inbox', m.common_inbox),
	ownerPage('owner-feedback', m.review_feedback),
	ownerPage('owner-issues', m.owner_issues),
	ownerPage('owner-billing', m.settings_billing),
	ownerPage('owner-coupons', m.owner_coupons),
	ownerPage('owner-activity', m.owner_changes)
];

export type OwnerTab = (typeof ownerPages)[number]['id'];

export function isOwnerTab(id: SettingsTabID): id is OwnerTab {
	return ownerPages.some((entry) => entry.id === id);
}

const settingsDestinationDefinitions = [
	...ownerPages,
	{
		id: 'profile',
		group: 'you',
		label: m.common_profile,
		loadingVariant: 'profile',
		access: 'everyone',
		aliases: ['account']
	},
	{
		id: 'preferences',
		group: 'you',
		label: m.common_preferences,
		loadingVariant: 'form',
		access: 'everyone'
	},
	{
		id: 'notifications',
		group: 'you',
		label: m.common_notifications,
		loadingVariant: 'cards',
		access: 'everyone'
	},
	{
		id: 'security',
		group: 'you',
		label: m.settings_security,
		loadingVariant: 'cards',
		access: 'everyone'
	},
	{
		id: 'developer',
		group: 'you',
		label: m.settings_developer,
		loadingVariant: 'list',
		access: 'everyone',
		aliases: ['tokens']
	},
	{
		id: 'general',
		group: 'workspace',
		label: m.common_general,
		loadingVariant: 'form',
		access: 'workspace-admin',
		aliases: ['workspace', 'media']
	},
	{
		id: 'appearance',
		group: 'workspace',
		label: m.video_editor_lottie_theme,
		loadingVariant: 'cards',
		wide: true,
		access: 'workspace-theme'
	},
	{
		id: 'brand',
		group: 'workspace',
		label: m.image_editor_brand,
		loadingVariant: 'form',
		access: 'workspace-editor'
	},
	{
		id: 'schedule',
		group: 'workspace',
		label: m.settings_posting_schedule,
		loadingVariant: 'list',
		access: 'workspace-admin'
	},
	{
		id: 'members',
		group: 'workspace',
		label: m.settings_members,
		loadingVariant: 'cards',
		access: 'everyone',
		aliases: ['team']
	},
	{
		id: 'people',
		group: 'organization',
		label: m.settings_all_members,
		loadingVariant: 'cards',
		access: 'organization-admin'
	},
	{
		id: 'branding',
		group: 'organization',
		label: m.settings_name_logo_themes,
		loadingVariant: 'form',
		access: 'organization-admin',
		aliases: ['app-branding']
	},
	{
		id: 'plan',
		group: 'organization',
		label: m.settings_plan,
		loadingVariant: 'cards',
		access: 'organization-admin',
		aliases: ['billing', 'organization'],
		hostedOnly: true
	},
	{
		id: 'sso',
		group: 'organization',
		label: m.settings_sso,
		loadingVariant: 'cards',
		access: 'organization-admin'
	},
	{
		id: 'audit',
		group: 'organization',
		label: m.settings_audit_title,
		loadingVariant: 'cards',
		access: 'organization-owner'
	},
	{
		id: 'ownership',
		group: 'organization',
		label: m.settings_ownership_heading,
		loadingVariant: 'form',
		access: 'organization-owner'
	},
	{
		id: 'instance',
		group: 'instance',
		label: m.settings_instance_status_tab,
		loadingVariant: 'list',
		wide: true,
		access: 'instance-admin'
	},
	{
		id: 'configuration',
		group: 'instance',
		label: m.settings_configuration,
		loadingVariant: 'list',
		wide: true,
		access: 'instance-admin'
	},
	{
		id: 'ai-prompts',
		group: 'instance',
		label: m.settings_ai_prompts,
		loadingVariant: 'form',
		wide: true,
		access: 'instance-admin'
	},
	{
		id: 'users',
		group: 'instance',
		label: m.settings_instance_users,
		loadingVariant: 'list',
		wide: true,
		access: 'instance-admin'
	},
	{
		id: 'instance-audit',
		group: 'instance',
		label: m.settings_instance_audit_title,
		loadingVariant: 'form',
		access: 'instance-admin'
	},
	// Destinations that moved out of Settings. They stay addressable so old
	// `?tab=` URLs and aliases keep resolving, then redirect.
	{
		id: 'accounts',
		group: 'workspace',
		label: m.accounts_heading,
		loadingVariant: 'list',
		access: 'everyone',
		aliases: ['social-accounts'],
		moved: true
	},
	{
		id: 'reposts',
		group: 'workspace',
		label: m.common_reposts,
		loadingVariant: 'list',
		access: 'everyone',
		moved: true
	}
] as const satisfies readonly SettingsDestinationDefinition[];

export type SettingsTabID = (typeof settingsDestinationDefinitions)[number]['id'];
export type SettingsDestinationID = SettingsTabID;
type DeclaredSettingsDestination = (typeof settingsDestinationDefinitions)[number];

export interface SettingsDestination {
	id: SettingsDestinationID;
	group: SettingsDestinationGroup;
	label: string;
	loadingVariant: SettingsLoadingVariant;
	/** Grids and tables use the whole width. Forms keep a readable column. */
	wide: boolean;
}

function meetsAccess(access: SettingsDestinationAccess, context: SettingsAccess): boolean {
	if (access === 'everyone') return true;
	if (access === 'instance-admin') return context.instanceAdmin;
	if (access === 'organization-owner')
		return context.ownsAnyOrganization || context.workspaceLoading;
	const workspace = context.workspace;
	// Until the workspace loads, keep the requested destination so a deep link
	// does not bounce away. With no workspace at all, nothing scoped to one shows.
	if (!workspace) return context.workspaceLoading;
	const organizationAdmin =
		workspace.organization_role === 'owner' || workspace.organization_role === 'admin';
	switch (access) {
		case 'workspace-editor':
			return workspace.can_edit;
		case 'workspace-admin':
			return workspace.role === 'admin';
		case 'workspace-theme':
			return workspace.role === 'admin' || organizationAdmin;
		case 'organization-admin':
			return organizationAdmin;
	}
}

function isVisible(destination: DeclaredSettingsDestination, context: SettingsAccess): boolean {
	if (destination.group === 'openpost')
		return Boolean(context.instanceAdmin && context.hostedBilling && context.cloudOwner);
	if ('moved' in destination && destination.moved) return false;
	if ('hostedOnly' in destination && destination.hostedOnly && !context.hostedBilling) return false;
	if (destination.group === 'workspace' && !context.workspace && !context.workspaceLoading)
		return false;
	return (
		meetsAccess(destination.access, context) &&
		isSettingsTabAvailable(context.workspace, destination.id)
	);
}

/** The destinations this person can use, in rail order. */
export function getSettingsDestinations(context: SettingsAccess): SettingsDestination[] {
	return settingsDestinationDefinitions
		.filter((destination) => isVisible(destination, context))
		.map((destination) => resolveSettingsDestination(destination));
}

export function getSettingsDestination(id: SettingsDestinationID): SettingsDestination {
	const destination = settingsDestinationDefinitions.find((candidate) => candidate.id === id);
	if (!destination) throw new Error(`Unknown settings destination: ${id}`);
	return resolveSettingsDestination(destination);
}

/**
 * The destination a `?tab=` value opens. A destination this person cannot use
 * opens the first one they can use in the same group, so a workspace link
 * lands on Members rather than leaving the workspace. Otherwise General,
 * Members, then Profile.
 */
export function normalizeSettingsTab(value: string | null, context: SettingsAccess): SettingsTabID {
	const destination = value
		? settingsDestinationDefinitions.find((candidate) => {
				const aliases: readonly string[] = 'aliases' in candidate ? candidate.aliases : [];
				return candidate.id === value || aliases.includes(value);
			})
		: undefined;
	if (
		destination &&
		(('moved' in destination && destination.moved) || isVisible(destination, context))
	)
		return destination.id;
	const sameGroup = destination
		? settingsDestinationDefinitions.find(
				(candidate) => candidate.group === destination.group && isVisible(candidate, context)
			)
		: undefined;
	if (sameGroup) return sameGroup.id;
	const fallback = settingsDestinationDefinitions.find(
		(candidate) =>
			(candidate.id === 'general' || candidate.id === 'members') && isVisible(candidate, context)
	);
	return fallback ? fallback.id : 'profile';
}

/**
 * Whether any workspace this person belongs to sits in an Organization they own.
 * An empty list means it is unknown (the Ownership route skips the workspace
 * bootstrap), so Audit and Ownership stay reachable and their panels decide.
 */
export function ownsAnyOrganization(
	workspaces: readonly { organization_role: 'owner' | 'admin' | 'member' }[]
): boolean {
	return (
		workspaces.length === 0 ||
		workspaces.some((workspace) => workspace.organization_role === 'owner')
	);
}

/** Whether this person can open a Settings destination; hide links to ones they cannot. */
export function canOpenSettingsTab(id: SettingsTabID, context: SettingsAccess): boolean {
	const destination = settingsDestinationDefinitions.find((candidate) => candidate.id === id);
	return Boolean(destination && isVisible(destination, context));
}

/**
 * Where a moved destination now lives, or null when the tab renders in
 * Settings. Query parameters survive the move so deep links and OAuth
 * callbacks keep working.
 */
export function settingsTabRedirect(id: SettingsDestinationID, url: ReadonlyURL): string | null {
	if (id === 'accounts') {
		const params = new URLSearchParams(url.search);
		params.delete('tab');
		const search = params.toString();
		return `/accounts${search ? `?${search}` : ''}${url.hash}`;
	}
	if (id === 'reposts') return '/workflows/reposts';
	return null;
}

function resolveSettingsDestination(destination: DeclaredSettingsDestination): SettingsDestination {
	const label = destination.label();
	return {
		id: destination.id,
		group: destination.group,
		label,
		loadingVariant: destination.loadingVariant,
		wide: 'wide' in destination && destination.wide
	};
}

/** The rail and page-header icon for each destination. */
export const settingsDestinationIcons = {
	profile: 'user',
	preferences: 'controls',
	notifications: 'notification',
	security: 'security',
	developer: 'code',
	general: 'settings',
	brand: 'image',
	schedule: 'time',
	members: 'users',
	plan: 'billing',
	appearance: 'appearance',
	sso: 'key',
	audit: 'history',
	ownership: 'organization',
	people: 'users',
	branding: 'appearance',
	owner: 'analytics',
	'owner-customers': 'users',
	'owner-inbox': 'inbox',
	'owner-feedback': 'feedback',
	'owner-issues': 'controls',
	'owner-billing': 'billing',
	'owner-coupons': 'tag',
	'owner-activity': 'history',
	instance: 'storage',
	configuration: 'settings',
	'ai-prompts': 'sparkles',
	users: 'users',
	'instance-audit': 'history',
	accounts: 'settings',
	reposts: 'settings'
} satisfies Record<SettingsDestinationID, ThemeIconRole>;
