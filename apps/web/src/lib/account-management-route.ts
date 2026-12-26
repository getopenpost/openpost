import type { components } from '#lib/api/types.js';
import type {
	AccountManagementContinuation,
	AccountManagementFeedback
} from '#lib/account-management.ts';
import { m } from '#lib/paraglide/messages.js';

export type AccountManagementURLFeedback = {
	kind:
		| 'oauth_cancelled'
		| 'oauth_failed'
		| 'zernio_failed'
		| 'facebook_no_pages'
		| 'instagram_no_page_linked_account'
		| 'token_exchange_failed'
		| 'profile_fetch_failed'
		| 'youtube_no_channel'
		| 'youtube_channel_suspended'
		| 'account_selection_failed'
		| 'account_save_failed';
	diagnostic?: string;
};

// Mirrors the server's typed HTTP diagnostic grammar. Callback URLs are
// user-editable, so never display arbitrary provider text from a query string.
const oauthDiagnostic =
	/^HTTP [45]\d{2}(?:; code=[A-Za-z0-9_.:-]{1,96})?(?:; subcode=[A-Za-z0-9_.:-]{1,96})?(?:; trace=[A-Za-z0-9_.:-]{1,96})?(?:; step=[a-z_]{1,40})?$/;

const profileDiagnostics = new Set([
	'profile=invalid_response',
	'profile=invalid_user_id',
	'profile=professional_account_required'
]);

export interface AccountManagementURLState {
	feedback: AccountManagementURLFeedback | null;
	workspaceID: string;
	cleanHref: string;
	zernioState?: string;
	setupAccountIDs?: string[];
}

export function isZernioCallback(params: Pick<URLSearchParams, 'has'>): boolean {
	return params.has('zernio_state') || params.has('connectionId') || params.has('connected');
}

export function interpretAccountManagementURL(url: URL): AccountManagementURLState {
	const params = new URLSearchParams(url.searchParams);
	// A Zernio return may contain profile data and arbitrary provider fields.
	// Only the opaque OpenPost state participates in completing the connection.
	if (isZernioCallback(params)) {
		const states = params.getAll('zernio_state');
		const state = states.length === 1 ? states[0] : '';
		const cancelled = ['access_denied', 'cancelled', 'canceled'].includes(
			params.get('error') ?? ''
		);
		const failed = !state.trim() || params.has('error') || params.get('connected') === 'false';
		return {
			feedback: failed ? { kind: cancelled ? 'oauth_cancelled' : 'zernio_failed' } : null,
			workspaceID: '',
			cleanHref: url.pathname,
			zernioState: failed ? '' : state
		};
	}
	const oauthStatus = params.get('oauth_status');
	const oauthReason = params.get('oauth_reason');
	const hasLegacyError = params.has('error');
	const workspaceID = params.get('workspace_id') ?? '';
	let feedback: AccountManagementURLFeedback | null = null;

	if (oauthStatus === 'failed' && oauthReason === 'facebook_no_pages') {
		feedback = { kind: 'facebook_no_pages' };
	} else if (oauthStatus === 'failed' && oauthReason === 'instagram_no_page_linked_account') {
		feedback = { kind: 'instagram_no_page_linked_account' };
	} else if (
		oauthStatus === 'failed' &&
		(oauthReason === 'token_exchange_failed' ||
			oauthReason === 'profile_fetch_failed' ||
			oauthReason === 'youtube_no_channel' ||
			oauthReason === 'youtube_channel_suspended' ||
			oauthReason === 'account_selection_failed' ||
			oauthReason === 'account_save_failed')
	) {
		feedback = { kind: oauthReason };
	} else if (oauthStatus === 'cancelled') feedback = { kind: 'oauth_cancelled' };
	else if (oauthStatus) feedback = { kind: 'oauth_failed' };
	else if (hasLegacyError) feedback = { kind: 'oauth_failed' };

	if (feedback) {
		const diagnostic = params.get('oauth_diagnostic');
		if (
			oauthStatus === 'failed' &&
			diagnostic &&
			(oauthDiagnostic.test(diagnostic) || profileDiagnostics.has(diagnostic))
		) {
			feedback.diagnostic = diagnostic;
		}
		params.delete('oauth_status');
		params.delete('oauth_reason');
		params.delete('oauth_diagnostic');
		params.delete('workspace_id');
		params.delete('error');
	}

	const setupAccountIDs = (params.get('setup_accounts') ?? '')
		.split(',')
		.map((id) => id.trim())
		.filter(Boolean);
	if (setupAccountIDs.length > 0) {
		params.delete('setup_accounts');
		params.delete('workspace_id');
	}

	const search = params.toString();
	const state: AccountManagementURLState = {
		feedback,
		workspaceID: feedback || setupAccountIDs.length > 0 ? workspaceID : '',
		cleanHref: `${url.pathname}${search ? `?${search}` : ''}${url.hash}`
	};
	if (setupAccountIDs.length > 0) state.setupAccountIDs = setupAccountIDs;
	return state;
}

export function presentAccountManagementFeedback(
	value: AccountManagementURLFeedback | null
): AccountManagementFeedback | null {
	if (!value) return null;
	if (value.kind === 'oauth_cancelled') {
		return { tone: 'info', message: m.accounts_oauth_cancelled() };
	}
	const messages = {
		oauth_failed: m.accounts_oauth_failed,
		zernio_failed: m.accounts_zernio_connect_failed,
		facebook_no_pages: m.accounts_oauth_facebook_no_pages,
		instagram_no_page_linked_account: m.accounts_oauth_instagram_no_page_linked_account,
		token_exchange_failed: m.accounts_oauth_token_exchange_failed,
		profile_fetch_failed: m.accounts_oauth_profile_fetch_failed,
		youtube_no_channel: m.accounts_oauth_youtube_no_channel,
		youtube_channel_suspended: m.accounts_oauth_youtube_channel_suspended,
		account_selection_failed: m.accounts_oauth_account_selection_failed,
		account_save_failed: m.accounts_oauth_account_save_failed
	};
	const message = messages[value.kind]();
	return {
		tone: 'error',
		message: value.diagnostic ? `${message} ${value.diagnostic}.` : message
	};
}

export function rememberAccountManagementContinuation(continuation: AccountManagementContinuation) {
	if (!('localStorage' in globalThis)) return;
	try {
		globalThis.localStorage.setItem('oauth_workspace_id', continuation.workspaceID);
		const fediverse = continuation.fediverse;
		if (fediverse?.instanceURL) {
			globalThis.localStorage.setItem('oauth_fediverse_provider', fediverse.provider);
			globalThis.localStorage.setItem('oauth_fediverse_instance_url', fediverse.instanceURL);
			globalThis.localStorage.removeItem('oauth_fediverse_server');
		} else if (fediverse?.serverName) {
			globalThis.localStorage.setItem('oauth_fediverse_provider', fediverse.provider);
			globalThis.localStorage.setItem('oauth_fediverse_server', fediverse.serverName);
			globalThis.localStorage.removeItem('oauth_fediverse_instance_url');
		}
		// Legacy Mastodon-only keys are left in place for callbacks already in flight.
	} catch {
		// Storage may be unavailable in hardened browser contexts; continuation is best-effort.
	}
}

export function accountManagementReturnHref(
	feedback?: 'failed' | 'cancelled',
	workspaceID = ''
): string {
	const params = new URLSearchParams();
	params.set('tab', 'accounts');
	if (feedback) params.set('oauth_status', feedback);
	if (workspaceID) params.set('workspace_id', workspaceID);
	const query = params.toString();
	return `/settings${query ? `?${query}` : ''}`;
}

export function clearAccountManagementContinuation() {
	if (!('localStorage' in globalThis)) return;
	try {
		globalThis.localStorage.removeItem('oauth_workspace_id');
		globalThis.localStorage.removeItem('oauth_mastodon_server');
		globalThis.localStorage.removeItem('oauth_mastodon_instance_url');
		globalThis.localStorage.removeItem('oauth_fediverse_provider');
		globalThis.localStorage.removeItem('oauth_fediverse_server');
		globalThis.localStorage.removeItem('oauth_fediverse_instance_url');
	} catch {
		// Storage may be unavailable in hardened browser contexts; clearing is best-effort.
	}
}

export type FediverseCodeContinuation = {
	provider: 'mastodon' | 'pixelfed';
	serverName: string;
	instanceURL: string;
};

export function readFediverseCodeContinuation():
	| (FediverseCodeContinuation & {
			workspaceID: string;
	  })
	| null {
	if (!('localStorage' in globalThis)) return null;
	try {
		const workspaceID = globalThis.localStorage.getItem('oauth_workspace_id') ?? '';
		const provider =
			globalThis.localStorage.getItem('oauth_fediverse_provider') ??
			(globalThis.localStorage.getItem('oauth_mastodon_server') ||
			globalThis.localStorage.getItem('oauth_mastodon_instance_url')
				? 'mastodon'
				: '');
		const serverName =
			globalThis.localStorage.getItem('oauth_fediverse_server') ??
			globalThis.localStorage.getItem('oauth_mastodon_server') ??
			'';
		const instanceURL =
			globalThis.localStorage.getItem('oauth_fediverse_instance_url') ??
			globalThis.localStorage.getItem('oauth_mastodon_instance_url') ??
			'';
		if (provider !== 'mastodon' && provider !== 'pixelfed') return null;
		return { provider, workspaceID, serverName, instanceURL };
	} catch {
		return null;
	}
}

export function accountConnectionHref(
	connection: components['schemas']['AccountConnectionResponse']
): string {
	const accountIDs = (connection.account_ids ?? []).join(',');
	if (!connection.open_fresh_composer) {
		const params = new URLSearchParams({
			tab: 'accounts',
			workspace_id: connection.workspace_id,
			setup_accounts: accountIDs
		});
		return `/settings?${params}`;
	}
	const params = new URLSearchParams({
		workspace_id: connection.workspace_id,
		account_ids: accountIDs
	});
	return `/?${params}`;
}
