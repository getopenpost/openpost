import type { Samples } from './api.ts';
import {
	accountByID,
	accounts,
	logo,
	minutesAgo,
	workspaceID,
	type SampleAccount
} from './world.ts';

const createdAt = '2026-01-14T10:00:00Z';

const setAccount = (account: SampleAccount, display_order: number) => ({
	social_account_id: account.id,
	platform: account.platform,
	account_username: account.username,
	account_avatar_url: logo,
	display_order
});
const without = (platform: string) => accounts.filter((item) => item.platform !== platform);

/** What each network reports about its accounts, for the feature switches in Settings. */
const features = ['analytics', 'engagement', 'messaging', 'grow'] as const;
const supported = (account: SampleAccount, feature: (typeof features)[number]) =>
	feature === 'analytics' ||
	(feature === 'engagement' && account.platform !== 'pinterest') ||
	(feature === 'messaging' && ['instagram', 'facebook', 'bluesky'].includes(account.platform)) ||
	(feature === 'grow' && account.platform === 'bluesky');
const externalCommentsSupported = (account: SampleAccount) =>
	['instagram', 'threads', 'facebook', 'bluesky', 'mastodon'].includes(account.platform);

export const accountSamples: Samples = {
	'/accounts': {
		get: accounts.map((account) => ({
			id: account.id,
			slug: `${account.platform}-littletram`,
			platform: account.platform,
			account_id: account.id,
			account_username: account.username,
			account_avatar_url: logo,
			instance_url: account.instance,
			is_active: true,
			capability_checked_at: minutesAgo(40),
			grant_destination_count: 1,
			shared_grant: false,
			messages_enabled: supported(account, 'messaging'),
			messaging_supported: supported(account, 'messaging'),
			thread_replies_supported: ['threads', 'bluesky', 'mastodon'].includes(account.platform)
		}))
	},
	'/accounts/{account_id}/post-imports': {
		get: ({ params }) => ({
			account_id: params.account_id,
			enabled: false,
			platform: accountByID(params.account_id)!.platform,
			posts: [],
			status: 'off',
			supported: true
		})
	},
	'/social-sets': {
		get: [
			{
				id: 'sample-set-everywhere',
				name: 'Everywhere',
				is_default: false,
				accounts: accounts.map(setAccount)
			},
			{
				id: 'sample-set-shop',
				name: 'Shop news',
				is_default: true,
				accounts: without('mastodon')
					.filter(({ platform }) => platform !== 'facebook')
					.map(setAccount)
			},
			{
				id: 'sample-set-talk',
				name: 'Studio talk',
				is_default: false,
				accounts: without('pinterest')
					.filter(({ platform }) => platform !== 'instagram' && platform !== 'facebook')
					.map(setAccount)
			}
		].map((set) => ({
			...set,
			created_at: createdAt,
			updated_at: createdAt,
			workspace_id: workspaceID
		}))
	},
	'/account-features': {
		get: accounts.flatMap((account) =>
			features.map((feature) => {
				const available = supported(account, feature);
				const state = available ? ('available' as const) : ('unsupported' as const);
				return {
					workspace_id: workspaceID,
					social_account_id: account.id,
					platform: account.platform,
					feature,
					availability: state,
					reason_code: state,
					supported: available,
					effective_enabled: available,
					stored_enabled: available,
					stored_exists: available
				};
			})
		)
	},
	'/external-comment-settings': {
		get: ({ query }) => {
			const requested = new Set(
				(query.get('account_ids') ?? '')
					.split(',')
					.map((id) => id.trim())
					.filter(Boolean)
			);
			const list =
				requested.size > 0 ? accounts.filter((account) => requested.has(account.id)) : accounts;
			return {
				settings: list.map((account) => {
					const ok = externalCommentsSupported(account);
					return {
						social_account_id: account.id,
						supported: ok,
						default_enabled_for_new: ok,
						stored_exists: ok,
						enabled: ok,
						effective_enabled: ok
					};
				})
			};
		}
	}
};
