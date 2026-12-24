import type { components } from '#lib/api/types.js';
import type { ComposerSettingValue } from '#lib/components/compose/settings-types.ts';
import { m } from '#lib/paraglide/messages.js';

type SettingDefinition = components['schemas']['SettingDefinition'];

// Name each message. Looking one up in `m` by key puts every message of the app, in every language,
// into the pages that call this.
export function settingLabel(setting: SettingDefinition): string {
	switch (setting.message_key) {
		case 'publishing.setting.paid.partnership':
			return m.publishing_setting_paid_partnership();
		case 'publishing.setting.default.language':
			return m.publishing_setting_default_language();
		case 'publishing.setting.localizations':
			return m.publishing_setting_localizations();
		case 'publishing.setting.caption.tracks':
			return m.publishing_setting_caption_tracks();
		case 'publishing.setting.first.comment':
			return m.publishing_setting_first_comment();
		case 'publishing.setting.link.title':
			return m.publishing_setting_link_title();
		case 'publishing.setting.link.description':
			return m.publishing_setting_link_description();
		case 'publishing.setting.channel.id':
			return m.accounts_fediverse_channel();
		case 'publishing.setting.category.id':
			return m.common_category();
		case 'publishing.setting.description':
			return m.common_description();
		case 'publishing.setting.tags':
			return m.common_tags();
		default:
			return setting.label;
	}
}

/** Whether a value says something its default does not. */
export function settingDiffers(
	setting: SettingDefinition,
	value: ComposerSettingValue | Array<string | number | boolean> | undefined
): boolean {
	if (value === undefined || value === null || value === '') return false;
	if (value === false) return setting.default === true;
	if (Array.isArray(value) && value.length === 0) return false;
	return value !== setting.default;
}

function staticAudienceLabel(setting: SettingDefinition, option: string): string | undefined {
	if (setting.key !== 'privacy_level' || setting.options_source) return;
	switch (option) {
		case 'PUBLIC_TO_EVERYONE':
			return m.accounts_zernio_audience_everyone();
		case 'MUTUAL_FOLLOW_FRIENDS':
			return m.accounts_zernio_audience_friends();
		case 'FOLLOWER_OF_CREATOR':
			return m.analytics_summary_followers();
		case 'SELF_ONLY':
			return m.accounts_zernio_audience_self();
	}
}

/** A provider's option value in words people read. */
export function optionLabel(setting: SettingDefinition, option: string): string {
	const audience = staticAudienceLabel(setting, option);
	if (audience) return audience;
	if (setting.key === 'mention_policy') {
		if (option === 'none') return m.compose_setting_mention_none();
		if (option === 'everyone') return m.compose_setting_mention_everyone();
		return m.compose_setting_mention_selected();
	}
	if (setting.key === 'graduation_strategy' && option === 'SS_PERFORMANCE') {
		return m.compose_setting_graduation_performance();
	}
	if (setting.key === 'license' && option === 'creativeCommon') {
		return m.compose_setting_license_creative_commons();
	}
	const words = option
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replaceAll('_', ' ')
		.toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}
