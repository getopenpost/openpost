import { isHostedEdition } from '#lib/edition.ts';
import { m } from '#lib/paraglide/messages.js';
import type { SettingsDestination, SettingsDestinationID } from '#lib/settings-navigation.ts';

interface SettingsSearchDefinition {
	tab: SettingsDestinationID;
	/** Id of the control or section to land on. */
	target: string;
	label: () => string;
	/** Other words people use for it. They match but are never shown. */
	words?: string;
	hostedOnly?: boolean;
}

export interface SettingsSearchResult {
	key: string;
	label: string;
	/** Where it lives: a setting's page, or a page's group. */
	page: string;
	href: string;
}

/**
 * Every setting worth jumping to. A target that is missing for this person or
 * this workspace leaves them at the top of its page.
 */
const definitions: readonly SettingsSearchDefinition[] = [
	{
		tab: 'profile',
		target: 'profile-display-name',
		label: m.settings_display_name,
		words: 'my name picture photo avatar'
	},
	{ tab: 'profile', target: 'profile-username', label: m.common_username, words: 'handle' },
	{ tab: 'profile', target: 'profile-public', label: m.common_public_profile },
	{
		tab: 'preferences',
		target: 'preferences-appearance',
		label: m.common_appearance,
		words: 'dark light mode night'
	},
	{ tab: 'preferences', target: 'preferences-language', label: m.common_language, words: 'locale' },
	{ tab: 'preferences', target: 'preferences-landing', label: m.personal_landing, words: 'home' },
	{
		tab: 'preferences',
		target: 'preferences-sidebar-drafts',
		label: m.personal_sidebar_drafts
	},
	{
		tab: 'preferences',
		target: 'preferences-compact-destination-tabs',
		label: m.personal_composer_compact_tabs
	},
	{ tab: 'preferences', target: 'preferences-sounds', label: m.common_interface_sounds },
	{
		tab: 'preferences',
		target: 'preferences-telemetry-row',
		label: m.personal_usage_data,
		words: 'cookies analytics privacy tracking'
	},
	{
		tab: 'notifications',
		target: 'notification-delivery',
		label: m.notifications_delivery_heading,
		words: 'email alerts bell'
	},
	{
		tab: 'notifications',
		target: 'notification-digest-time',
		label: m.notifications_digest_time,
		words: 'daily email summary'
	},
	{
		tab: 'notifications',
		target: 'notification-queue',
		label: m.notifications_queue_heading,
		words: 'empty queue'
	},
	{ tab: 'notifications', target: 'notification-mutes', label: m.notifications_mutes_heading },
	{ tab: 'security', target: 'security-email-edit', label: m.settings_email_address },
	{
		tab: 'security',
		target: 'security-two-step-title',
		label: m.settings_security_two_step,
		words: '2fa mfa totp authenticator recovery codes'
	},
	{ tab: 'security', target: 'security-passkeys-title', label: m.settings_passkeys },
	{
		tab: 'security',
		target: 'security-sessions-title',
		label: m.settings_active_sessions,
		words: 'devices sign out logout'
	},
	{ tab: 'security', target: 'account-password', label: m.settings_change_password },
	{
		tab: 'security',
		target: 'account-export',
		label: m.settings_export_data,
		words: 'export gdpr'
	},
	{
		tab: 'security',
		target: 'account-delete',
		label: m.settings_delete_account,
		words: 'close remove'
	},
	{
		tab: 'developer',
		target: 'mcp-connect',
		label: m.settings_mcp_connect_heading,
		words: 'ai assistant mcp claude chatgpt codex tools'
	},
	{
		tab: 'developer',
		target: 'api-tokens',
		label: m.settings_tokens_heading,
		words: 'key secret mcp n8n sdk'
	},
	{ tab: 'developer', target: 'mcp-activity', label: m.settings_mcp_activity },
	{
		tab: 'developer',
		target: 'connected-applications',
		label: m.settings_connected_apps,
		words: 'oauth integrations'
	},
	{ tab: 'general', target: 'workspace-name-input', label: m.common_workspace_name },
	{
		tab: 'general',
		target: 'workspace-image',
		label: m.settings_workspace_image_url,
		words: 'logo picture avatar'
	},
	{ tab: 'general', target: 'workspace-color', label: m.settings_workspace_color },
	{ tab: 'general', target: 'timezone-select', label: m.common_timezone, words: 'date time clock' },
	{ tab: 'general', target: 'week-start-select', label: m.settings_week_starts },
	{
		tab: 'general',
		target: 'require-client-review',
		label: m.settings_require_client_review,
		words: 'approval approve'
	},
	{ tab: 'general', target: 'client-review', label: m.settings_allow_review_links },
	{ tab: 'general', target: 'approver-review-only', label: m.settings_approver_review_only },
	{ tab: 'general', target: 'link-domains', label: m.links_domains, words: 'short links' },
	{
		tab: 'general',
		target: 'comment-triage',
		label: m.engagement_triage_title,
		words: 'inbox spam'
	},
	{
		tab: 'general',
		target: 'media-generation',
		label: m.generation_settings_title,
		words: 'studio router video image audio key'
	},
	{ tab: 'general', target: 'workspace-danger', label: m.workspace_delete_confirm },
	{
		tab: 'schedule',
		target: 'posting-schedule',
		label: m.settings_weekly_times,
		words: 'queue slots'
	},
	{
		tab: 'schedule',
		target: 'random-delay',
		label: m.settings_time_variation,
		words: 'random delay'
	},
	{ tab: 'schedule', target: 'time-picker-range', label: m.settings_time_picker_range },
	{
		tab: 'members',
		target: 'team-invite-email',
		label: m.settings_invite_email,
		words: 'team people add email'
	},
	{
		tab: 'members',
		target: 'team-invitations-heading',
		label: m.settings_pending_invitations
	},
	{ tab: 'members', target: 'team-access-history-heading', label: m.settings_access_history },
	{
		tab: 'sso',
		target: 'sso-providers',
		label: m.settings_sso_providers,
		words: 'saml oidc okta entra google'
	},
	{ tab: 'sso', target: 'sso-policy', label: m.settings_sso_policy },
	{ tab: 'sso', target: 'sso-domains', label: m.settings_sso_domains },
	{
		tab: 'ownership',
		target: 'ownership-transfer-heading',
		label: m.settings_ownership_transfer_heading
	},
	{
		tab: 'ownership',
		target: 'organization-delete-heading',
		label: m.organization_delete_confirm
	},
	{
		tab: 'instance',
		target: 'instance-backup',
		label: m.settings_backup_title,
		words: 'export import zip'
	},
	{
		tab: 'instance',
		target: 'ai-spend',
		label: m.ai_spend_title,
		words: 'AI spend usage cost models tokens'
	},
	{
		tab: 'instance',
		target: 'provider-health',
		label: m.provider_health_title,
		words: 'provider health delivery failures incidents queues',
		hostedOnly: true
	},
	{
		tab: 'branding',
		target: 'app-branding-logo',
		label: m.brand_logo,
		words: 'app logo branding white label'
	},
	{
		tab: 'branding',
		target: 'app-branding-name',
		label: m.app_branding_name,
		words: 'app name branding white label'
	},
	{
		tab: 'branding',
		target: 'themes',
		label: m.theme_library_heading,
		words: 'import colors default lock'
	},
	{ tab: 'instance', target: 'external-applications', label: m.settings_external_apps }
];

const byTab = Map.groupBy(definitions, ({ tab }) => tab);

function settingsFor(tab: SettingsDestinationID) {
	return (byTab.get(tab) ?? []).filter(({ hostedOnly }) => !hostedOnly || isHostedEdition());
}

/** Single settings on the pages this person can open, for the command palette. */
export function singleSettings(destinations: readonly SettingsDestination[]) {
	return destinations.flatMap((destination) =>
		settingsFor(destination.id).map(({ target, label, words }) => ({
			destination,
			target,
			label: label(),
			words,
			href: `/settings?tab=${destination.id}#${target}`
		}))
	);
}

/** Words that find a whole page. */
const pageWords = new Map<SettingsDestinationID, string>([
	['appearance', 'appearance colors font'],
	['brand', 'colors logos fonts brand kit'],
	['plan', 'billing invoice card subscription upgrade price usage limits'],
	['members', 'team invite people roles'],
	['branding', 'white label'],
	['configuration', 'environment smtp email provider keys'],
	['audit', 'history events'],
	['instance-audit', 'history events']
]);

/** Lower case without accents, so "fuso horario" finds "Fuso horário". */
function fold(value: string): string {
	return value
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.toLocaleLowerCase();
}

/**
 * Settings and pages holding every typed word, best match first: names that
 * start with the query, then names that contain it, then related words.
 */
export function searchSettings(
	query: string,
	destinations: readonly SettingsDestination[],
	groupLabels: Partial<Record<SettingsDestination['group'], string>> = {}
): SettingsSearchResult[] {
	const typed = fold(query.trim());
	if (!typed) return [];
	const words = typed.split(/\s+/);
	const found: { rank: number; result: SettingsSearchResult }[] = [];

	function consider(result: SettingsSearchResult, related: string) {
		const label = fold(result.label);
		const all = `${label} ${fold(result.page)} ${fold(related)}`;
		if (!words.every((word) => all.includes(word))) return;
		const rank = label.startsWith(typed) ? 0 : words.every((word) => label.includes(word)) ? 1 : 2;
		found.push({ rank, result });
	}

	for (const destination of destinations) {
		const href = `/settings?tab=${destination.id}`;
		consider(
			{
				key: destination.id,
				label: destination.label,
				page: groupLabels[destination.group] ?? '',
				href
			},
			pageWords.get(destination.id) ?? ''
		);
		for (const { target, label, words: related } of settingsFor(destination.id)) {
			consider(
				{ key: target, label: label(), page: destination.label, href: `${href}#${target}` },
				related ?? ''
			);
		}
	}
	return found.sort((a, b) => a.rank - b.rank).map(({ result }) => result);
}
