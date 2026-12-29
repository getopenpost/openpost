import { expect, it, describe } from 'vitest';
import { resolveAppPath } from './app-path.ts';
import { safeSameOriginRedirect } from './redirects';
import { interpretAccountManagementURL } from './account-management-route';

describe('concrete app paths', () => {
	it('keeps concrete paths verbatim instead of reading them as route IDs', () => {
		expect(resolveAppPath('/u/(alice)?tab=posts#top')).toBe('/u/(alice)?tab=posts#top');
		expect(resolveAppPath('/settings?tab=profile')).toBe('/settings?tab=profile');
	});

	it('refuses paths that are not root-relative', () => {
		expect(() => resolveAppPath('https://example.com/')).toThrow();
		expect(() => resolveAppPath('//example.com/')).toThrow();
	});
});

describe('safeSameOriginRedirect', () => {
	it('preserves a same-origin path, query, and hash', () => {
		const url = new URL(
			`https://app.openpo.st/login?redirect=${encodeURIComponent('/calendar?view=week#scheduled')}`
		);

		expect(safeSameOriginRedirect(url)).toBe('/calendar?view=week#scheduled');
	});

	it.each([
		'https://example.com/steal',
		'//example.com/steal',
		'/parent/%2e%2e//example.com/steal',
		'\\example.com\\steal',
		'javascript:alert(1)'
	])('rejects an unsafe redirect target: %s', (redirect) => {
		const url = new URL(`https://app.openpo.st/login?redirect=${encodeURIComponent(redirect)}`);

		expect(safeSameOriginRedirect(url)).toBe('/');
	});
});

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

	it('reads which accounts just came back and leaves a clean address', () => {
		const url = new URL(
			'https://app.example/accounts?workspace_id=ws-1&setup_accounts=facebook-1,instagram-1#list'
		);
		expect(interpretAccountManagementURL(url)).toEqual({
			feedback: null,
			workspaceID: 'ws-1',
			cleanHref: '/accounts#list',
			setupAccountIDs: ['facebook-1', 'instagram-1']
		});
	});
});
