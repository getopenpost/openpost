import type { components } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';
import { formatRecordTime } from './relative-time.ts';
import { optionLabel, settingDiffers, settingLabel } from './setting-label.ts';

type SettingDefinition = components['schemas']['SettingDefinition'];

export interface SettingRow {
	key: string;
	label: string;
	value: string;
}

/** The post's preview draws these, or they are boxes its author ticked to send it. */
const leftOut =
	/^(text_card.*|quote_url|poll_(options|question|duration|duration_minutes|expires_in_seconds)|express_consent_given|content_preview_confirmed)$/u;
const drawnControls = new Set(['cover_frame', 'cover_index']);
/** These store what they picked as an ID or a record, which says nothing to a person. */
const pickers = new Set([
	'remote_picker',
	'media_picker',
	'gif_picker',
	'captions_file',
	'structured_editor',
	'media_tags'
]);

function readable(value: unknown): value is string {
	return typeof value === 'string' && !/^[\w:-]*\d[\w:-]*$/u.test(value) && !/^[[{]/u.test(value);
}

function settingValue(setting: SettingDefinition, value: unknown): string {
	if (typeof value === 'boolean') return value ? m.common_yes() : m.common_no();
	if (pickers.has(setting.control) && !readable(value)) {
		return setting.required ? '' : m.common_added();
	}
	if (setting.constraints?.date_time) return formatRecordTime(String(value)) || String(value);
	const words = (item: unknown) =>
		setting.options?.includes(String(item)) ? optionLabel(setting, String(item)) : String(item);
	if (Array.isArray(value)) return value.map(words).join(', ');
	return value instanceof Object ? '' : words(value);
}

/** What someone chose for a post. Settings left at their default say nothing, so they stay out. */
export function settingSummary(
	definitions: readonly SettingDefinition[],
	values: Record<string, unknown>
): SettingRow[] {
	const rows = definitions.flatMap((setting) => {
		const value = values[setting.key];
		if (leftOut.test(setting.key) || drawnControls.has(setting.control)) return [];
		// "Made for kids" is a question, so No is an answer.
		const answered = value === false && setting.control === 'optional_boolean';
		if (!answered && !settingDiffers(setting, value)) return [];
		const text = settingValue(setting, value).trim();
		return text ? [{ key: setting.key, label: settingLabel(setting), value: text }] : [];
	});
	// These words go out under someone's name, so they show even where the setting is not listed.
	const comment = values.first_comment;
	if (
		typeof comment === 'string' &&
		comment.trim() &&
		!rows.some((row) => row.key === 'first_comment')
	) {
		rows.push({
			key: 'first_comment',
			label: m.publishing_setting_first_comment(),
			value: comment.trim()
		});
	}
	return rows;
}
