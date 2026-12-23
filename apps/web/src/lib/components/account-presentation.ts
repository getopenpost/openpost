import type { ProviderInfo, SocialAccount } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	presentProviderReadiness,
	type ProviderReadinessPresentation
} from '#lib/provider-readiness.ts';
import {
	formatAccountPlatformLabel,
	formatSocialAccountName,
	getPlatformName
} from '#lib/utils.ts';

export type ProviderEntry = ProviderInfo;

export function isConnectorProvider(provider: ProviderEntry): boolean {
	return provider.auth_mode === 'preconfigured' && Boolean(provider.installation_id);
}

export function accountDisplayName(account: SocialAccount): string {
	const displayName = formatSocialAccountName(
		account.account_username,
		account.platform,
		account.alias
	);
	if (displayName) return displayName;
	if (account.instance_url) return account.instance_url.replace('https://', '');
	return account.account_id || account.platform;
}

export function accountSoftwareName(account: SocialAccount): string {
	const software = account.fediverse_software?.trim() ?? '';
	if (!software || software === account.platform) return '';
	return getPlatformName(software);
}

/** The network an account posts to, the way people name it everywhere they write and read posts. */
export function destinationPlatformName(account: Pick<SocialAccount, 'platform'>): string {
	return getPlatformName(account.platform);
}

/** The network and how it is connected, for the places that manage or tell apart connections. */
export function connectionPlatformName(
	account: Pick<SocialAccount, 'platform' | 'publishing_backend' | 'zernio_managed'>
): string {
	const platform = getPlatformName(account.platform);
	return account.publishing_backend === 'zernio' && !account.zernio_managed
		? m.accounts_zernio_platform({ platform })
		: platform;
}

export function destinationAccountLabel(
	account: Pick<SocialAccount, 'account_username' | 'platform' | 'slug' | 'account_id'>
): string {
	return formatAccountPlatformLabel(
		formatSocialAccountName(account.account_username, account.platform) ||
			account.slug ||
			account.account_id ||
			'',
		destinationPlatformName(account)
	);
}

export function accountPlatformName(account: SocialAccount, entries: ProviderEntry[]): string {
	if (account.publishing_backend === 'zernio') return connectionPlatformName(account);
	const softwareName = accountSoftwareName(account);
	if (softwareName) return softwareName;
	const provider = entries.find(
		(entry) =>
			(entry.installation_id && entry.installation_id === account.provider_installation_id) ||
			(!entry.installation_id && entry.platform === account.platform)
	);
	return provider ? providerTitle(provider) : getPlatformName(account.platform);
}

export function accountContextLabel(account: SocialAccount, entries: ProviderEntry[]): string {
	return formatAccountPlatformLabel(
		accountDisplayName(account),
		accountPlatformName(account, entries)
	);
}

export function accountSlug(account: SocialAccount): string {
	return account.slug || account.account_username || account.account_id || account.platform;
}

export const INSTANCE_PLATFORMS = new Set(['mastodon', 'pixelfed', 'peertube', 'lemmy', 'piefed']);

export function accountServer(account: SocialAccount): string {
	if (!INSTANCE_PLATFORMS.has(account.platform) || !account.instance_url) return '';
	try {
		return new URL(account.instance_url).host;
	} catch {
		return account.instance_url.replace(/^https?:\/\//, '').replace(/\/$/, '');
	}
}

export function accountKindLabel(account: SocialAccount): string {
	const label = account.account_kind?.replaceAll('_', ' ').trim() ?? '';
	return label ? label[0].toUpperCase() + label.slice(1) : '';
}

export function providerTitle(provider: ProviderEntry): string {
	return provider.display_name || getPlatformName(provider.platform);
}

export function providerDescription(provider: ProviderEntry): string {
	switch (provider.platform) {
		case 'mastodon':
			return m.accounts_provider_custom_mastodon();
		case 'pixelfed':
			return m.accounts_provider_custom_pixelfed();
		case 'x':
			return m.accounts_provider_x();
		case 'threads':
			return m.accounts_provider_threads();
		case 'bluesky':
			return m.accounts_provider_bluesky();
		case 'slack':
			return m.accounts_provider_slack();
		case 'discord':
			return m.accounts_provider_discord();
		case 'linkedin':
			return m.accounts_provider_linkedin();
		case 'instagram':
			return m.accounts_provider_instagram();
		case 'facebook':
			return m.accounts_provider_facebook();
		case 'youtube':
			return m.accounts_provider_youtube();
		case 'peertube':
			return m.accounts_provider_peertube();
		case 'lemmy':
			return m.accounts_provider_lemmy();
		case 'piefed':
			return m.accounts_provider_piefed();
		case 'devnull':
			return m.accounts_provider_devnull();
		case 'tiktok':
			return m.accounts_provider_tiktok();
		default:
			return provider.description || m.common_connect_an_account();
	}
}

export function providerReadiness(provider: ProviderEntry): ProviderReadinessPresentation {
	return presentProviderReadiness(provider.readiness, 'connect');
}

export function providerStatusLabel(provider: ProviderEntry): string {
	if (isConnectorProvider(provider) && providerCanConnect(provider)) {
		return m.accounts_custom_connector();
	}
	if (provider.status === 'planned') return m.accounts_provider_planned();
	switch (providerReadiness(provider).state) {
		case 'unsupported':
			return m.provider_readiness_label_unsupported();
		case 'disabled':
			return m.provider_readiness_label_disabled();
		case 'needs_configuration':
			return m.provider_readiness_label_needs_configuration();
		case 'reconnect_required':
			return m.common_reconnect_required();
		case 'degraded':
			return m.provider_readiness_label_degraded();
		case 'approval_required':
			return m.provider_readiness_label_approval_required();
		case 'trial_only':
			return m.provider_readiness_label_trial_only();
		case 'policy_restricted':
			return m.provider_readiness_label_policy_restricted();
		case 'certification_required':
			return m.provider_readiness_label_certification_required();
		case 'expired_proof':
			return m.provider_readiness_label_expired_proof();
		case 'healthy':
		default:
			return '';
	}
}

export function readinessStateMessage(state: string, platform: string): string {
	switch (state) {
		case 'unsupported':
			return m.provider_readiness_unsupported({ platform });
		case 'disabled':
			return m.provider_readiness_disabled({ platform });
		case 'needs_configuration':
			return m.provider_readiness_needs_configuration({ platform });
		case 'reconnect_required':
			return m.provider_readiness_reconnect_required({ platform });
		case 'degraded':
			return m.provider_readiness_degraded({ platform });
		case 'approval_required':
			return m.provider_readiness_approval_required({ platform });
		case 'trial_only':
			return m.provider_readiness_trial_only({ platform });
		case 'policy_restricted':
			return m.provider_readiness_policy_restricted({ platform });
		case 'certification_required':
			return m.provider_readiness_certification_required({ platform });
		case 'expired_proof':
			return m.provider_readiness_expired_proof({ platform });
		case 'healthy':
		default:
			return '';
	}
}

export function providerReadinessMessage(provider: ProviderEntry): string {
	return readinessStateMessage(providerReadiness(provider).state, providerTitle(provider));
}

export function providerHasNativeConnection(provider: ProviderEntry): boolean {
	return (
		provider.auth_mode !== 'zernio' &&
		provider.status !== 'planned' &&
		provider.configured &&
		providerReadiness(provider).canProceed
	);
}

export function providerCanConnect(provider: ProviderEntry): boolean {
	return provider.zernio_available === true || providerHasNativeConnection(provider);
}

export function providerNeedsAdminSetup(provider: ProviderEntry): boolean {
	if (provider.zernio_available) return false;
	if (provider.status === 'planned') return true;
	const action = providerReadiness(provider).action;
	return action === 'configure' || action === 'contact_admin';
}

/** Networks most people come for, in the order they are offered. */
const POPULAR_PLATFORMS = [
	'instagram',
	'linkedin',
	'x',
	'tiktok',
	'youtube',
	'threads',
	'facebook',
	'bluesky',
	'pinterest'
];

export function splitPopularProviders(providers: ProviderEntry[]) {
	const rank = (provider: ProviderEntry) =>
		isConnectorProvider(provider) ? -1 : POPULAR_PLATFORMS.indexOf(provider.platform);
	return {
		popular: providers.filter((p) => rank(p) >= 0).sort((a, b) => rank(a) - rank(b)),
		more: providers.filter((p) => rank(p) < 0)
	};
}

/** How a person signs in to this network, or nothing when OpenPost has no plain name for it. */
export function providerConnectionMethod(provider: ProviderEntry): string {
	if (!providerHasNativeConnection(provider)) {
		if (!provider.zernio_available) return '';
		return provider.zernio_managed ? m.common_sign_in() : m.accounts_method_zernio();
	}
	switch (provider.auth_mode) {
		case 'oauth':
			return m.common_sign_in();
		case 'oauth_oob':
			return m.accounts_method_server();
		case 'app_password':
			return provider.platform === 'bluesky'
				? m.accounts_app_password()
				: m.accounts_method_password();
		case 'ssh_signature':
			return m.accounts_devnull_private_key();
		case 'webhook':
			return m.accounts_method_webhook();
		case 'bot':
			return m.accounts_method_bot();
		default:
			return '';
	}
}
