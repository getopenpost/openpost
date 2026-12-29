import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSettingsDestinations } from './settings-navigation.ts';
import { searchSettings, singleSettings } from './settings-search.ts';

const everyone = {
	instanceAdmin: false,
	hostedBilling: true,
	workspaceLoading: false,
	ownsAnyOrganization: false
};
const owner = getSettingsDestinations({
	...everyone,
	ownsAnyOrganization: true,
	workspace: { role: 'admin', can_edit: true, can_approve: true, organization_role: 'owner' }
});
const viewer = getSettingsDestinations({
	...everyone,
	workspace: { role: 'viewer', can_edit: false, can_approve: false, organization_role: 'member' }
});

describe('searchSettings', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('finds app identity and only offers reports available on this instance', () => {
		const admin = getSettingsDestinations({ ...everyone, workspace: null, instanceAdmin: true });
		expect(searchSettings('app name', owner)[0]?.href).toBe(
			'/settings?tab=branding#app-branding-name'
		);
		expect(searchSettings('app logo', owner)[0]?.href).toBe(
			'/settings?tab=branding#app-branding-logo'
		);
		expect(searchSettings('app logo', viewer)).toEqual([]);
		expect(searchSettings('AI spend', owner)).toEqual([]);
		expect(searchSettings('AI spend', admin)[0]?.href).toBe('/settings?tab=instance#ai-spend');
		expect(searchSettings('provider health', admin)).toEqual([]);
		vi.stubGlobal('document', { querySelector: () => ({ content: 'cloud' }) });
		expect(searchSettings('provider health', admin)[0]?.href).toBe(
			'/settings?tab=instance#provider-health'
		);
		expect(singleSettings(admin).some((entry) => entry.target === 'provider-health')).toBe(true);
	});

	it('links to the setting itself and says which page it is on', () => {
		expect(searchSettings('timezone', owner)[0]).toMatchObject({
			label: 'Timezone',
			page: 'General',
			href: '/settings?tab=general#timezone-select'
		});
	});

	it('finds settings by other words, in any order and without accents', () => {
		expect(searchSettings('2fa', owner)[0]?.href).toContain('#security-two-step-title');
		expect(searchSettings('invoice', owner)[0]?.href).toBe('/settings?tab=plan');
		expect(searchSettings('MODE dárk', owner)[0]?.href).toContain('#preferences-appearance');
	});

	it('puts names before related words', () => {
		expect(searchSettings('theme', owner)[0]?.href).toBe('/settings?tab=appearance');
	});

	it('leaves out settings the person cannot open', () => {
		expect(searchSettings('timezone', viewer)).toEqual([]);
		expect(searchSettings('invoice', viewer)).toEqual([]);
	});

	it('returns nothing for an empty or unknown query', () => {
		expect(searchSettings('  ', owner)).toEqual([]);
		expect(searchSettings('zzzz', owner)).toEqual([]);
	});
});
