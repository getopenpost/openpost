import type { components } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';

type SettingDefinition = components['schemas']['SettingDefinition'];
type MessageFunction = () => string;

function asGeneratedMessageRegistry<Module extends object>(module: Module) {
	// SAFETY: Paraglide generates callable exports. Destination setting message keys identify the
	// zero-input publishing-setting subset, but arrive as server metadata rather than static keys.
	return module as Module & Record<string, MessageFunction | undefined>;
}

const messageRegistry = asGeneratedMessageRegistry(m);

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
		case 'publishing.setting.channel.id':
			return m.accounts_fediverse_channel();
		case 'publishing.setting.category.id':
			return m.common_category();
		case 'publishing.setting.description':
			return m.common_description();
		case 'publishing.setting.tags':
			return m.common_tags();
	}
	const messageKey = setting.message_key.replaceAll('.', '_');
	return messageRegistry[messageKey]?.() ?? setting.label;
}

export function staticAudienceLabel(
	setting: SettingDefinition,
	option: string
): string | undefined {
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
