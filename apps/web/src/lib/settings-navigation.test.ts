import { describe, expect, it } from 'vitest';
import {
	getSettingsDestinations,
	normalizeSettingsTab,
	type SettingsAccess
} from './settings-navigation.ts';

type Workspace = NonNullable<SettingsAccess['workspace']>;

function member(
	role: string,
	organizationRole: Workspace['organization_role'],
	extra: Partial<Workspace> = {}
): Workspace {
	return {
		role,
		can_edit: role === 'admin' || role === 'editor',
		can_approve: false,
		review_only_access: false,
		organization_role: organizationRole,
		...extra
	};
}

function access(workspace: Workspace, extra: Partial<SettingsAccess> = {}): SettingsAccess {
	return {
		instanceAdmin: false,
		hostedBilling: true,
		workspace,
		workspaceLoading: false,
		ownsAnyOrganization: workspace.organization_role === 'owner',
		...extra
	};
}

function visible(context: SettingsAccess) {
	return getSettingsDestinations(context).map((destination) => destination.id);
}

const personal = ['profile', 'preferences', 'notifications', 'security', 'developer'];

describe('settings destinations by role', () => {
	it('gives an Organization owner every Workspace and Organization destination in order', () => {
		expect(visible(access(member('admin', 'owner')))).toEqual([
			...personal,
			'general',
			'appearance',
			'brand',
			'schedule',
			'members',
			'people',
			'branding',
			'plan',
			'sso',
			'audit',
			'ownership'
		]);
	});

	it('keeps Audit log and Ownership for the Organization owner', () => {
		const ids = visible(access(member('admin', 'admin')));
		expect(ids).toEqual(expect.arrayContaining(['people', 'branding', 'plan', 'sso']));
		expect(ids).not.toContain('audit');
		expect(ids).not.toContain('ownership');
	});

	it('shows an Organization member only the Workspace destinations their role can use', () => {
		expect(visible(access(member('editor', 'member')))).toEqual([...personal, 'brand', 'members']);
		expect(visible(access(member('viewer', 'member')))).toEqual([...personal, 'members']);
		expect(visible(access(member('admin', 'member')))).toEqual([
			...personal,
			'general',
			'appearance',
			'brand',
			'schedule',
			'members'
		]);
	});

	it('confines a review-only approver to personal destinations', () => {
		const confined = member('approver', 'member', { can_approve: true, review_only_access: true });
		expect(visible(access(confined))).toEqual([
			'profile',
			'preferences',
			'notifications',
			'security'
		]);
	});

	it('requires both explicit Cloud ownership and instance administration for the owner console', () => {
		const orgOwner = member('admin', 'owner');
		const configured = access(orgOwner, {
			instanceAdmin: true,
			cloudOwner: true,
			hostedBilling: true
		});
		const tabs = getSettingsDestinations(configured)
			.filter((page) => page.group === 'openpost')
			.map((page) => page.id);
		expect(tabs).toEqual([
			'owner',
			'owner-customers',
			'owner-inbox',
			'owner-feedback',
			'owner-issues',
			'owner-billing',
			'owner-coupons',
			'owner-activity'
		]);
		for (const tab of tabs) expect(normalizeSettingsTab(tab, configured)).toBe(tab);
		for (const denied of [
			{ ...configured, instanceAdmin: false },
			{ ...configured, cloudOwner: false },
			{ ...configured, hostedBilling: false }
		]) {
			for (const tab of tabs) {
				expect(visible(denied)).not.toContain(tab);
				expect(normalizeSettingsTab(tab, denied)).not.toBe(tab);
			}
		}
	});

	it('offers Plan and usage only on the hosted edition and Instance only to instance admins', () => {
		const owner = member('admin', 'owner');
		expect(visible(access(owner, { hostedBilling: false }))).not.toContain('plan');
		expect(visible(access(owner))).not.toContain('instance');
		expect(visible(access(owner, { instanceAdmin: true }))).toEqual(
			expect.arrayContaining(['instance', 'configuration', 'ai-prompts', 'users', 'instance-audit'])
		);
	});
});

describe('normalizeSettingsTab', () => {
	it('resolves aliases, including the old app-branding tab', () => {
		const owner = access(member('admin', 'owner'));
		expect(normalizeSettingsTab('app-branding', owner)).toBe('branding');
		expect(normalizeSettingsTab('team', owner)).toBe('members');
		expect(normalizeSettingsTab('accounts', owner)).toBe('accounts');
	});

	it('falls back to a destination the person can see', () => {
		expect(normalizeSettingsTab(null, access(member('admin', 'owner')))).toBe('general');
		expect(normalizeSettingsTab('ownership', access(member('admin', 'admin')))).toBe('people');
		expect(normalizeSettingsTab(null, access(member('viewer', 'member')))).toBe('members');
		expect(normalizeSettingsTab('schedule', access(member('editor', 'member')))).toBe('brand');
		expect(normalizeSettingsTab('general', access(member('viewer', 'member')))).toBe('members');
		expect(normalizeSettingsTab('audit', access(member('editor', 'member')))).toBe('members');
		expect(normalizeSettingsTab('nonsense', access(member('viewer', 'member')))).toBe('members');
	});

	it('keeps Audit log and Ownership for owners of another Organization', () => {
		const ids = visible(access(member('editor', 'member'), { ownsAnyOrganization: true }));
		expect(ids).toEqual(expect.arrayContaining(['audit', 'ownership']));
		expect(ids).not.toContain('people');
	});

	it('hides workspace and Organization destinations when there is no workspace', () => {
		const none: SettingsAccess = {
			instanceAdmin: false,
			hostedBilling: true,
			workspace: null,
			workspaceLoading: false,
			ownsAnyOrganization: false
		};
		expect(visible(none)).toEqual(personal);
		expect(normalizeSettingsTab('general', none)).toBe('profile');
	});

	it('keeps the requested destination while the workspace loads', () => {
		const loading: SettingsAccess = {
			instanceAdmin: false,
			hostedBilling: true,
			workspace: null,
			workspaceLoading: true,
			ownsAnyOrganization: false
		};
		expect(normalizeSettingsTab('schedule', loading)).toBe('schedule');
		expect(normalizeSettingsTab('instance', loading)).toBe('general');
	});
});
