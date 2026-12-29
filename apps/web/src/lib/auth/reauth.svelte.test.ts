import { afterEach, expect, it, vi } from 'vitest';
import { captureWebReauthGrant, takeReauthGrant } from './reauth.ts';

const initialURL = location.href;
afterEach(() => {
	vi.restoreAllMocks();
	history.replaceState(history.state, '', initialURL);
	sessionStorage.removeItem('openpost_reauth_pending_action');
	sessionStorage.removeItem('openpost_reauth_grants');
});

it('strips a returned grant even when session storage cannot be read', () => {
	history.replaceState(history.state, '', '#reauth_grant=test&tab=security');
	vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
		throw new DOMException('Blocked', 'SecurityError');
	});
	captureWebReauthGrant();
	expect(location.hash).toBe('#tab=security');
	expect(takeReauthGrant('identity.link')).toBe('');
});

it('never returns a one-time grant that could not be consumed', () => {
	sessionStorage.setItem('openpost_reauth_pending_action', 'identity.link');
	history.replaceState(history.state, '', '#reauth_grant=test');
	captureWebReauthGrant();
	vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
		throw new DOMException('Full', 'QuotaExceededError');
	});
	expect(takeReauthGrant('identity.link')).toBe('');
	vi.restoreAllMocks();
	expect(takeReauthGrant('identity.link')).toBe('');
});
