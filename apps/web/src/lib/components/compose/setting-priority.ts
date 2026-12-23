import type { components } from '#lib/api/types.js';

type SettingDefinition = components['schemas']['SettingDefinition'];

/**
 * What people decide post by post, in the order they decide it. Everything else on a network waits
 * behind "More options", unless the network requires it or the post already uses it.
 */
const everydaySettings = [
	'topic_type',
	'section_id',
	'title',
	'pin_title',
	'photo_title',
	'document_title',
	'video_title',
	'video_description',
	'description',
	'body',
	'destination_link',
	'call_to_action',
	'action_url',
	'cover_media_id',
	'thumbnail_media_id',
	'cover_index',
	'cover_timestamp_ms',
	'topic_tag',
	'spoiler_text',
	'visibility',
	'reply_settings',
	'reply_control',
	'reply_gate',
	'comment',
	'playlist_id',
	'collaborators',
	'first_comment',
	'commercial_content'
];

/** Few enough to read at a glance, so hiding some of them would only add a click. */
const SHOW_ALL_LIMIT = 4;

/** The setting whose answer reveals this one, so both stay in the same place. */
function rootSetting(
	setting: SettingDefinition,
	byKey: Map<string, SettingDefinition>,
	seen = new Set<string>()
): SettingDefinition {
	if (everydaySettings.includes(setting.key) || seen.has(setting.key)) return setting;
	seen.add(setting.key);
	const owner =
		byKey.get(setting.parent ?? '') ??
		(setting.dependencies ?? [])
			.map((dependency) => byKey.get(dependency.key))
			.find((candidate) => candidate && !candidate.required);
	return owner ? rootSetting(owner, byKey, seen) : setting;
}

export interface SplitSettings {
	shown: SettingDefinition[];
	more: SettingDefinition[];
}

/**
 * Splits visible settings into the ones to show and the ones to tuck away. `wasUsed` must describe
 * the values from when the panel opened, so nothing moves while someone is editing.
 */
export function splitSettings(
	visible: SettingDefinition[],
	all: SettingDefinition[],
	wasUsed: (setting: SettingDefinition) => boolean
): SplitSettings {
	const byKey = new Map(all.map((setting) => [setting.key, setting]));
	const usedRoots = new Set(all.filter(wasUsed).map((setting) => rootSetting(setting, byKey).key));
	const rank = (setting: SettingDefinition): number => {
		const root = rootSetting(setting, byKey);
		if (root.required) return 0;
		const everyday = everydaySettings.indexOf(root.key);
		if (everyday >= 0) return 1 + everyday;
		return usedRoots.has(root.key) ? everydaySettings.length + 1 : Number.POSITIVE_INFINITY;
	};
	const ranked = visible.map((setting) => ({ setting, rank: rank(setting) }));
	const shown = ranked
		.filter((entry) => Number.isFinite(entry.rank))
		.sort((a, b) => a.rank - b.rank)
		.map((entry) => entry.setting);
	const more = ranked.filter((entry) => !Number.isFinite(entry.rank)).map((entry) => entry.setting);
	if (shown.length === 0 || more.length === 1 || visible.length <= SHOW_ALL_LIMIT) {
		return { shown: [...shown, ...more], more: [] };
	}
	return { shown, more };
}
