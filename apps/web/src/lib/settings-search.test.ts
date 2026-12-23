import { describe, expect, it } from 'vitest';
import { getSettingsDestinations } from './settings-navigation.ts';
import { searchSettings } from './settings-search.ts';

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
