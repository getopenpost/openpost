import { expect, it } from 'vitest';
import { setLocale } from '#lib/paraglide/runtime.js';
import {
	formatCount,
	growthRefreshPlacement,
	selectInitialAccount,
	syncErrorKind,
	type SocialAccount,
	type SyncStateView
} from './growth-helpers';

function account(id: string, platform: string, is_active = true): SocialAccount {
	return {
		id,
		platform,
		is_active,
		account_avatar_url: '',
		account_id: id,
		account_username: id,
		slug: id,
		grant_destination_count: 1,
		instance_url: '',
		messages_enabled: false,
		messaging_supported: false,
		shared_grant: false,
		thread_replies_supported: false
	};
}

it('only selects active supported accounts and preserves an eligible selection', () => {
	const unsupported = [account('one', 'instagram'), account('two', 'bluesky', false)];
	expect(selectInitialAccount([])).toBeNull();
	expect(selectInitialAccount(unsupported)).toBeNull();
	const accounts = [
		...unsupported,
		account('three', 'mastodon:example.org'),
		account('four', 'bluesky')
	];
	expect(selectInitialAccount(accounts, 'two')).toBe('three');
	expect(selectInitialAccount(accounts, 'four')).toBe('four');
});

it('stops offering recovery from the previous refresh when its retry starts', () => {
	const failed: SyncStateView = {
		id: 'sync',
		workspace_id: 'workspace',
		social_account_id: 'account',
		platform: 'bluesky',
		created_at: '',
		updated_at: '',
		current_generation_id: '',
		status: 'failed',
		error_code: 'provider_unavailable'
	};
	expect(syncErrorKind(failed)).toBe('failed');
	expect(syncErrorKind({ ...failed, status: 'queued' })).toBeNull();
	expect(syncErrorKind({ ...failed, status: 'refreshing' })).toBeNull();
});

it('keeps the first search in the empty state until recommendations have been generated', () => {
	expect(growthRefreshPlacement(undefined, 0)).toBe('first');
	expect(growthRefreshPlacement('idle', 0)).toBe('first');
	expect(growthRefreshPlacement('queued', 0)).toBe('toolbar');
	expect(growthRefreshPlacement('ok', 0)).toBe('empty');
	expect(growthRefreshPlacement('ok', 2)).toBe('toolbar');
});

it('formats counts using the active locale by default and honors an explicit locale override', () => {
	try {
		setLocale('de', { reload: false });
		expect(formatCount(12345)).toBe(new Intl.NumberFormat('de-DE').format(12345));
		expect(formatCount(12345, 'en-US')).toBe(new Intl.NumberFormat('en-US').format(12345));
	} finally {
		setLocale('en', { reload: false });
	}
});
