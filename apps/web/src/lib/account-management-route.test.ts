import { describe, expect, it } from 'vitest';
import { interpretAccountManagementURL } from './account-management-route';

describe('interpretAccountManagementURL', () => {
	it('keeps a provider diagnostic that names the failing exchange step', () => {
		const diagnostic = 'HTTP 400; code=1; trace=AoLviBHM8szOIIhx; step=code_exchange';
		const url = new URL('https://app.example/settings');
		url.searchParams.set('oauth_status', 'failed');
		url.searchParams.set('oauth_reason', 'token_exchange_failed');
		url.searchParams.set('oauth_diagnostic', diagnostic);
		expect(interpretAccountManagementURL(url).feedback).toEqual({
			kind: 'token_exchange_failed',
			diagnostic
		});
	});
});
